# Deploying cbAnnotServer (Cell Browser login / annotation API)

The backend is a Flask app. In production it runs under **gunicorn** on the
cells server, and **Apache reverse-proxies `/api`** to it. This is the route
Max chose (ticket #37492): it avoids tying us to RedHat's system Python the way
mod_wsgi would, and it lets the Genome Browser reuse the same auth service later
without every server being locked to one interpreter.

```
browser ──HTTPS──▶ Apache (cells vhost) ──/api──▶ gunicorn ──▶ Flask (wsgi.py)
         static files ◀── docroot (htdocs-cells)                      │
                                                         MySQL (hgcentral, cb* tables)
                                                                      │ cbDeJobs
                                                  DE worker (de/deWorker.py, one machine)
```

The DE worker is the only other piece: it takes comparisons queued in the
`cbDeJobs` table and writes the results back there (see `de/README.md`). The web
service and the worker share nothing but the database.

Everything the frontend talks to is under `/api`; everything else is the normal
static Cell Browser served from the docroot.

## Pieces

| File | What it is |
|------|------------|
| `wsgi.py` (parent dir) | WSGI entry point: `wsgi:application` |
| `gunicorn.conf.py` (parent dir) | gunicorn settings, all env-overridable |
| `run-gunicorn.sh` | Activates the venv and execs gunicorn; run by systemd/cron |
| `cbAnnotServer.service` | systemd unit (recommended keep-alive) |
| `watchdog.sh` | cron keep-alive fallback if systemd isn't available |
| `restart-gunicorn.sh` | reload (`SIGHUP`) or hard-restart the running gunicorn; run as its owner (otto) |
| `apache-cells-api.conf` | ProxyPass snippet to paste into the cells vhosts |
| `cb.conf.sample` | Site config template for the docroot (read by the frontend) |
| `providers.conf.sample` | Sign-in provider template (server-side, holds secrets, chmod 600) |
| `schema-mysql.sql` | The seven `cb*` tables, to create by hand in hgcentral |
| `copy_sqlite_to_mysql.py` | One-off copy of an old SQLite database into those tables |
| `migrate-*.sql` | Column changes for tables made from an older `schema-mysql.sql`. The service refuses to start, naming the missing columns, until they're applied |

## One-time setup

1. **Virtualenv + deps** (in `src/cbAnnotServer`):
   ```
   python3 -m venv venv
   source venv/bin/activate
   pip install -r requirements.txt      # includes gunicorn
   ```
2. **Database.** Create the tables once with `hgsql hgcentraltest < deploy/schema-mysql.sql`
   (`hgcentral` on the RR). The service never creates tables on MySQL and stops
   at startup if any is missing, so its MySQL account needs only SELECT, INSERT,
   UPDATE and DELETE on the seven `cb*` tables. For local development an
   `sqlite:///` URI works too; the service then creates the tables itself.
3. **Secret key** — generate once and keep it stable so logins survive restarts:
   ```
   python -c 'import secrets; print(secrets.token_hex(32))'
   ```

## Runtime configuration (environment)

Set these where the process is launched (the systemd unit, or an env file the
cron watchdog sources). See `config.py` for the full list.

| Variable | Production value |
|----------|------------------|
| `CBANNOT_SECRET_KEY` | the long random string from step 3 |
| `CBANNOT_HGCONF` | `/usr/local/apache/cgi-bin/hg.conf`: use the Genome Browser's `central.*` host, user, password and db, re-read for each new connection, so a changed password needs no restart |
| `CBANNOT_DATABASE_URI` | instead of `CBANNOT_HGCONF`: `mysql+pymysql://USER:PASSWORD@HOST/hgcentral?charset=utf8mb4` (URL-encode special characters in the password). Set one, not both |
| `CBANNOT_MAX_CONTENT_LENGTH` | optional; largest request in bytes, default 12 MB so a save fits MySQL's 16 MB limits |
| `CBANNOT_BIND` | `127.0.0.1:5051` (must match the ProxyPass target) |
| `CBANNOT_COOKIE_SECURE` | `true` (site is HTTPS) |
| `CBANNOT_SITE_BASE_URL` | `https://cells.ucsc.edu` (used in email links) |
| `CBANNOT_MAIL_BACKEND` | `sendmail` (the RR) hands mail to the local sendmail program like the Genome Browser's hgLogin; `smtp` sends through a mail server; default `console` only prints tokens to the log (this is why verification emails don't arrive until it's set) |
| `CBANNOT_MAIL_FROM` | From address, `cells@ucsc.edu` on the RR, so replies reach the team |
| `CBANNOT_MAIL_BOUNCE` | with `sendmail`: where bounces go (`-f`); default the From address |
| `CBANNOT_SENDMAIL` | with `sendmail`: the program, default `/usr/sbin/sendmail` |
| `CBANNOT_MAIL_SERVER`, `CBANNOT_MAIL_PORT` | with `smtp`: the mail server, e.g. `localhost` and `25` |
| `CBANNOT_PROVIDERS_CONF` | path to the sign-in provider conf file; default `/cluster/home/otto/cellsServer/etc/providers.conf` (see OAuth below) |
| `DE_DATA_HOSTS` | optional; hosts a DE job's dataUrl may name. The default covers the cells sites |
| `DE_MAX_JOBS_PER_REQUESTER` / `DE_MAX_JOBS_TOTAL` | optional; DE queue limits (2 / 20) |
| `DE_DATA_DIR` | optional; this node's copy of the datasets, for DE result reuse and lanes (`/usr/local/apache/htdocs-cells`) |
| `DE_REUSE` | optional; `0` turns DE result reuse off |

## Email (verification / password reset)

The service ships with `CBANNOT_MAIL_BACKEND=console`, which **prints** the
verification link to the log and sends nothing — handy in dev, but it means real
signups never receive an email. To actually send, the same way the Genome
Browser's sign-up mail goes out (sendmail -t -oi -f BOUNCE), set:
```
CBANNOT_MAIL_BACKEND=sendmail
CBANNOT_MAIL_FROM=cells@ucsc.edu
```
or, to go through a mail server instead:
```
CBANNOT_MAIL_BACKEND=smtp
CBANNOT_MAIL_SERVER=localhost      # local Sendmail listens on :25
CBANNOT_MAIL_PORT=25
CBANNOT_MAIL_FROM=cells@ucsc.edu
```
then restart gunicorn (on cells the otto watchdog re-launches it and re-sources
the env file). Signup no longer 500s if the MTA hiccups — the account is still
created and the user can use "resend verification".

## OAuth sign-in (Google, ORCID, CILogon, anything else that speaks OIDC)

Providers are **configured, not coded**. Every one is an OpenID Connect issuer,
so none needs its own code path: drop a stanza into `providers.conf`, restart
gunicorn, and the button appears in the sign-in dialog. No code change, no
release, no frontend edit.

Copy `deploy/providers.conf.sample` to
`/cluster/home/otto/cellsServer/etc/providers.conf` (or set
`CBANNOT_PROVIDERS_CONF`) and fill in credentials:

```ini
[provider:google]
client_id     = ...
client_secret = ...

[provider:cilogon]
client_id     = cilogon:/client_id/xxxxxxxx
client_secret = ...
```

`google`, `orcid`, `orcid-sandbox`, `cilogon`, `globus` and `microsoft` are
built-in presets (`providers.py`) supplying the discovery URL, scope and button
label, so credentials are the whole stanza. Any other OIDC issuer works too —
give it a `discovery` URL and a `label`. Full key list is in the sample file.

**This file holds client secrets: keep it off the web tree and `chmod 600` it.**
The service logs a warning at startup if it is group- or world-readable. It is
*not* the frontend's `cb.conf`, which the browser fetches over HTTP.

A stanza with no `client_id`/`client_secret` is skipped silently, so a provider
can ship dormant: no button appears and `/api/auth/oauth/<slug>/...` 404s until
the app is registered. `GET /api/auth/providers` reports what is live, and the
frontend builds its buttons from that list — nothing in `cellBrowser.js` names
an individual provider.

Registered **redirect URIs** must match exactly, one per provider slug:
```
https://cells-test.gi.ucsc.edu/api/auth/oauth/<slug>/callback
https://cells.ucsc.edu/api/auth/oauth/<slug>/callback          # prod, later
```

The legacy `CBANNOT_GOOGLE_*` / `CBANNOT_ORCID_*` environment variables still
work and are folded in as if they were stanzas, so an existing deployment keeps
running untouched. A stanza for the same slug wins. Prefer the conf file for
anything new.

### Institutional login (InCommon / eduGAIN)

Use **CILogon**, not Shibboleth. CILogon is an OIDC broker in front of InCommon
and eduGAIN — thousands of campus IdPs, plus ORCID, Google and Microsoft — so
from this service's point of view it is one more OIDC provider. Becoming a SAML
service provider directly would mean `mod_shib`, federation metadata,
certificates, per-IdP attribute release negotiation, and a second authentication
path in the app; the broker avoids all of it.

Two settings matter when enabling it:

- **`subject_claim`** (default `sub`). Some campus IdPs recycle
  `eduPersonPrincipalName` when a person leaves, which would hand a departed
  user's account to whoever inherits the username. Where the federation
  guarantees a permanent identifier, name that claim instead.
- **`trust_email` stays `no`.** CILogon relays whatever the upstream campus IdP
  asserts, across thousands of institutions of varying rigour. See below.

### How an external login maps to an account

`oauth_identities` holds one row per `(provider, subject)`, and a user may have
several. Resolution order in `oauth._find_or_create`:

1. A known `(provider, subject)` is that account, always.
2. Otherwise, if the provider is `trust_email = yes` **and** asserted
   `email_verified` **and** the address matches an existing account, adopt that
   account and attach this identity to it.
3. Otherwise create a new account.

Both conditions in step 2 matter. An issuer that hands out unverified addresses
would otherwise let someone take over an existing account by signing up there
with the victim's address — which is why `trust_email` defaults to off
everywhere but Google, and why the `email_verified` claim is checked on top of
it. When an account is created from an untrusted email it starts with no address
of its own; the user can add and verify one, or link from a signed-in session.

**Linking.** The same person arriving through Google directly and through
CILogon presents two different subjects, and without linking the second becomes
a second, empty account. Signing in while already signed in
(`/api/auth/oauth/<slug>/login?link=1`, reachable from *Linked sign-ins…* in the
account menu) attaches the new identity to the current account instead. The
account menu dialog also unlinks; both it and the API refuse to remove the last
remaining way in. `cbannot_admin.py identities` lists everything, and
`cbannot_admin.py unlink <id>` does the same from the shell.

An identity already bound to a *different* account is refused rather than moved:
merging two accounts means merging their annotations and DE runs, which should
not happen behind the user's back.

### Moving from SQLite to MySQL

The tables were renamed for hgcentral (`users` became `cbUsers`, `annotations`
became `cbAnnotations`, and so on), and this version refuses to start on an SQLite
file that still has the old names rather than quietly starting with empty tables.
To move an existing SQLite database over, create the tables, then copy:

```
hgsql hgcentraltest < deploy/schema-mysql.sql
CBANNOT_DATABASE_URI='mysql+pymysql://...' ./venv/bin/python3 deploy/copy_sqlite_to_mysql.py /path/to/cbAnnot.db
```

It opens the SQLite file read-only, copies into empty tables only, keeps row ids
(so share links stay the same) and writes everything in one transaction. Then
point `CBANNOT_DATABASE_URI` at MySQL and restart.

## Keeping it running

**Preferred — systemd** (`cbAnnotServer.service`). Restarts on crash and on
reboot. Installing it needs root, so hand it to the admins:
```
# after filling in the placeholders in the unit file
sudo cp cbAnnotServer.service /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now cbAnnotServer
systemctl status cbAnnotServer
```

**Fallback — cron watchdog** (`watchdog.sh`) if systemd isn't an option. Add to
the deploy user's crontab:
```
* * * * *  /ABS/PATH/src/cbAnnotServer/deploy/watchdog.sh >> /var/log/cbAnnotServer/watchdog.log 2>&1
@reboot    /ABS/PATH/src/cbAnnotServer/deploy/watchdog.sh >> /var/log/cbAnnotServer/watchdog.log 2>&1
```
Point it at an installed copy that only the service's maintainers can write,
never at a developer's checkout: anyone who can edit the code runs it as the
deploy user. On hgwdev, otto runs the copy that
`make install-annot` puts in /cluster/home/otto/cellsServer/cbAnnotServer
(see ucsc/README.md).

## Apache

In each cells VirtualHost in `/usr/local/apache/conf.d/vhosts.conf`:

1. **Remove the dead dataset-search proxy** (present in the `cells-test` vhost):
   ```
   ProxyPass        /api/search http://127.0.0.1:3001/search
   ProxyPassReverse /api/search http://127.0.0.1:3001/search
   ```
   That prototype is retired — the 3001 backend is gone and nothing calls
   `/api/search`. Removing it also avoids a ProxyPass ordering trap (a bare
   `/api` before a more specific `/api/search` would shadow it).
2. **Add** the `apache-cells-api.conf` snippet (the `/api` → gunicorn proxy).

Then:
```
sudo apachectl configtest && sudo apachectl graceful
```
This edit needs root and coordination with whoever owns the cells box.

## Frontend config (`cb.conf`)

Copy `cb.conf.sample` to `cb.conf` in each docroot (`htdocs-cells`,
`htdocs-cells-beta`). The frontend fetches it at startup to learn where the
login API lives. On cells.ucsc.edu leave `annotApiBase` empty (same host, Apache
proxies `/api` locally). On a mirror/sandbox with no backend, point it at a
server that has one:
```
annotApiBase=https://cells.ucsc.edu
```
`cbUpgrade` never overwrites `cb.conf`, so it survives code deploys.

### Code-only sandboxes (`dataRoot`)

`dataRoot` points the frontend at data served from somewhere other than the
directory the code was loaded from, so you can run a sandbox that holds only
`index.html`, `js/`, `css/` and `cb.conf` against the shared dataset tree
instead of copying hundreds of GB:

```
# in htdocs-cells-mspeir/cb.conf
dataRoot=https://cells-test.gi.ucsc.edu
```

Everything under the data tree moves with it: the dataset directories,
`search.json`, `genes/` and `downloads/markers/`. The code's own files, and
`cb.conf` itself, are always read from the directory serving the page.

Set up such a sandbox with:
```
cbUpgrade -o /usr/local/apache/htdocs-cells-mspeir --code
cp cb.conf.sample /usr/local/apache/htdocs-cells-mspeir/cb.conf
# then edit dataRoot in that file
```

An absolute URL crosses origins, so the data host must send
`Access-Control-Allow-Origin` (the `cells*` vhosts on hgwdev already do). To
stay same-origin, use a server-absolute path instead (`dataRoot=/cells-data`)
and add an Apache `Alias` for it.

## Verifying end to end

```
# 1. gunicorn answers on the loopback port
curl -s http://127.0.0.1:5051/api/health          # -> {"ok": true}

# 2. Apache forwards /api to it
curl -s https://cells-test.gi.ucsc.edu/api/health # -> {"ok": true}

# 3. The provider list matches providers.conf (empty "providers" = none loaded;
#    check the startup log line "OAuth sign-in enabled for: ...")
curl -s https://cells-test.gi.ucsc.edu/api/auth/providers

# 4. In the browser: Sign in menu -> create account -> verify -> sign in.
#    With CBANNOT_MAIL_BACKEND=console the verification link is printed to the
#    service log (journalctl -u cbAnnotServer, or the watchdog gunicorn log).

# 5. Each configured provider: Sign in menu -> its button -> consent -> you land
#    back in the app signed in. Then account menu -> "Linked sign-ins..." ->
#    add a second provider -> confirm it attaches to the SAME account rather
#    than creating a new one (cbannot_admin.py identities shows both on one
#    user_id).
```
