"""
The database connection for the web service and the DE workers (RM #38664).

Two ways to name the database, set exactly one:

  CBANNOT_DATABASE_URI  a full SQLAlchemy URI, password included
                        (mysql+pymysql://USER:PW@HOST/hgcentral?charset=utf8mb4,
                        or sqlite:///... for development)
  CBANNOT_HGCONF        the Genome Browser's hg.conf, e.g.
                        /usr/local/apache/cgi-bin/hg.conf. The connection uses its
                        central.host, central.user, central.password and central.db
                        (plus central.port or central.socket if set), following
                        "include" lines such as "include hg.conf.private".

With CBANNOT_HGCONF the file is read again for every new connection, so when the
central password changes, the services pick it up without a restart: connections
already open keep working, and each one is replaced within pool_recycle (an hour)
using the new password.

Standard library plus SQLAlchemy and PyMySQL only, so the web service (no numpy)
and the worker can both import it.
"""
import os

# Strict mode: an over-long value is an error, not silently cut short
# (hgcentral's server default is non-strict).
INIT_COMMAND = "SET SESSION sql_mode='STRICT_TRANS_TABLES,NO_ENGINE_SUBSTITUTION'"

# pool_pre_ping/pool_recycle: MySQL drops idle connections after wait_timeout,
# and without these the first request after a quiet night fails with "MySQL
# server has gone away". Ignored by SQLite.
POOL_OPTIONS = {"pool_pre_ping": True, "pool_recycle": 3600}

DEFAULT_URI = "sqlite:////cluster/home/otto/cellsServer/db/cbAnnot.db"


def readHgConf(path, _seen=None):
    """name -> value from an hg.conf, the way the CGIs read it: name=value lines,
    # comments, "include FILE" relative to the including file, later lines win."""
    path = os.path.abspath(path)
    seen = _seen if _seen is not None else set()
    if path in seen:
        raise ValueError("%s: include loop" % path)
    seen.add(path)
    conf = {}
    with open(path) as fh:
        for line in fh:
            line = line.strip()
            if not line or line.startswith("#"):
                continue
            if line.startswith("include") and line[7:8] in (" ", "\t"):
                inc = line[7:].strip()
                if not os.path.isabs(inc):
                    inc = os.path.join(os.path.dirname(path), inc)
                conf.update(readHgConf(inc, seen))
                continue
            if "=" in line:
                name, value = line.split("=", 1)
                conf[name.strip()] = value.strip()
    return conf


def centralParams(path):
    """PyMySQL connect() arguments for the central database named in hg.conf."""
    conf = readHgConf(path)
    missing = [k for k in ("central.user", "central.password", "central.db")
               if not conf.get(k)]
    if not conf.get("central.host") and not conf.get("central.socket"):
        missing.insert(0, "central.host")
    if missing:
        # names only: never put a value from this file in a message
        raise ValueError("%s has no %s" % (path, ", ".join(missing)))
    args = {"user": conf["central.user"], "password": conf["central.password"],
            "database": conf["central.db"], "charset": "utf8mb4",
            "init_command": INIT_COMMAND}
    if conf.get("central.socket"):
        args["unix_socket"] = conf["central.socket"]
    else:
        args["host"] = conf["central.host"]
        if conf.get("central.port"):
            args["port"] = int(conf["central.port"])
    return args


def engineSettings(environ=None):
    """(uri, engine options) for create_engine or Flask-SQLAlchemy."""
    env = os.environ if environ is None else environ
    uri, hgconf = env.get("CBANNOT_DATABASE_URI"), env.get("CBANNOT_HGCONF")
    if uri and hgconf:
        raise ValueError("set CBANNOT_DATABASE_URI or CBANNOT_HGCONF, not both")
    opts = dict(POOL_OPTIONS)
    if hgconf:
        first = centralParams(hgconf)          # fail at startup if the file is wrong
        import pymysql

        def connect():
            return pymysql.connect(**centralParams(hgconf))
        opts["creator"] = connect
        # No credentials in the URI: the creator makes every connection. The
        # host and database are there so messages can name them.
        where = first.get("host", "localhost")
        if first.get("port"):
            where += ":%d" % first["port"]
        return "mysql+pymysql://%s/%s" % (where, first["database"]), opts
    uri = uri or DEFAULT_URI
    if uri.startswith("mysql"):
        opts["connect_args"] = {"init_command": INIT_COMMAND}
    return uri, opts
