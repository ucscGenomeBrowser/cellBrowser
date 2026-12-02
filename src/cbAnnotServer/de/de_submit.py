"""
Differential-expression submit / status / cancel API (Redmine #24912, #38664).

The job queue is a table, cbDeJobs (models.DeJob). This service, which also
handles sign-in, adds a row for each comparison and reads it back when the
browser asks for status. The worker (deWorker.py), on whichever machine has the
datasets, takes queued rows in order, runs them, and writes progress and the
gzipped result into the row. The two only share the database, so every web
node can take jobs and one machine runs them.

The frontend (cellBrowser.js deSubmitJobHttp) speaks one URL:
    POST   <deUrl>            body = the builder spec  -> {jobId, status}
    GET    <deUrl>?jobId=...                            -> {status, stage, ...,
                                                            result:{genes,n_pop1,n_pop2,filters}}
    DELETE <deUrl>?jobId=...                            -> cancel

Settings (app.config or environment):
    DE_DATA_HOSTS              hosts a job's dataUrl may point at (see deCache.checkDataUrl)
    DE_MAX_JOBS_PER_REQUESTER  queued+running jobs one person may have (2)
    DE_MAX_JOBS_TOTAL          queued+running jobs across everyone (20)
    DE_QUEUE_STALE_SEC         unfinished jobs older than this stop counting
                               toward those limits (3600)
    DE_DATA_DIR                this web node's copy of the datasets, to read
                               the file stamps and totals index for reuse and
                               lanes (/usr/local/apache/htdocs-cells). Without
                               it there, nothing is reused and every job is slow.
    DE_REUSE                   0 turns result reuse off (on)
    DE_RETENTION_DAYS          how old a result may be and still be reused (7),
                               the same setting the worker deletes rows by

Reuse: a new comparison gets a finished job's result, as a new done row, only
when the worker spec is the same (dePlan.specHash), the dataset files are the
same as when that job read them (dePlan.dataStamp), and the result came from the
current DE code (dePlan.RESULT_VERSION). Anything else runs.

Lanes: each job is "fast" or "slow" (dePlan.lane). A worker started with
DE_LANES=fast only takes fast jobs, so quick comparisons don't wait behind a
long one.

The builder spec (from deBuildSpec) is translated to the worker's spec shape
(pop1/pop2 selectors + method + parameters) before it is stored.
"""
import gzip
import json
import os
import re
import secrets
from datetime import datetime, timedelta

from flask import Blueprint, request, jsonify, current_app

from extensions import db
from models import DeJob

try:
    from . import deCache, dePlan, jobLog
except ImportError:          # run standalone
    import deCache
    import dePlan
    import jobLog

bp = Blueprint("de", __name__)

# the browser's test names -> runDeJob methods. "auto" lets the worker use the
# precomputed group totals (a t-test) when the comparison and dataset allow it.
_TEST_TO_METHOD = {"wilcox": "wilcoxon", "wilcoxon": "wilcoxon",
                   "ttest": "ttest", "t-test": "ttest", "auto": "auto"}

_FINISHED = ("done", "failed", "canceled")


def _cfg(key, default=None):
    return current_app.config.get(key) or os.environ.get(key) or default


def _cfgInt(key, default):
    try:
        return int(_cfg(key, default))
    except (TypeError, ValueError):
        return default


# A dataset name is a docroot-relative path, possibly collection-nested (a/b).
# Anything else (absolute paths, "..") could walk the worker's local-docroot
# read out of the docroot.
_DATASET_RE = re.compile(r"^[A-Za-z0-9_.+-]+(/[A-Za-z0-9_.+-]+)*$")


def _checkSpec(fe):
    """Return None if a builder spec is safe to queue, else a reason it isn't."""
    ds = fe.get("dataset")
    if not isinstance(ds, str) or not _DATASET_RE.match(ds) \
            or any(p in (".", "..") for p in ds.split("/")):
        return "bad dataset name"
    dataUrl = fe.get("dataUrl")
    if dataUrl is not None:
        if not isinstance(dataUrl, str):
            return "bad dataUrl"
        return deCache.checkDataUrl(dataUrl, deCache.dataHosts(_cfg("DE_DATA_HOSTS")))
    return None


def translateSpec(fe):
    """Builder spec (deBuildSpec) -> worker spec.json.

    Builder: {dataset, field, groupA:{values,filter}, groupB:'rest'|{values,filter},
              test, minPct, subsample, lfcCut, padjCut}
    Worker : {dataset, pop1:{type:'field',field,values,filter?}, pop2:'rest'|{...},
              method, parameters:{min_cells}}
    lfcCut/padjCut are client-side display filters and are intentionally NOT sent
    to compute (the table re-filters locally); minPct/subsample are Phase-2 TODO.
    """
    field = fe["field"]

    def pop(sideKey):
        g = fe.get(sideKey)
        if g == "rest":
            return "rest"
        # A group on a custom-annotation field arrives as explicit cell barcodes
        # (the field isn't in meta.tsv); a group on a real metadata field arrives
        # as field+values for the worker to resolve.
        if g.get("ids") is not None:
            sel = {"type": "cellIds", "ids": g["ids"]}
        else:
            sel = {"type": "field", "field": field, "values": g.get("values", [])}
        gf = g.get("filter")
        if gf and gf.get("field"):
            flt = {"field": gf["field"]}
            if gf.get("values") is not None:     # multi-value filter (new)
                flt["values"] = list(gf["values"])
            else:                                # single value (back-compat)
                flt["value"] = gf.get("value", "")
            sel["filter"] = flt
        return sel

    test = (fe.get("test") or "wilcox").lower()
    method = _TEST_TO_METHOD.get(test, test)  # unimplemented tests -> worker errors clearly

    parameters = {"min_cells": 25}   # matches the builder's 25-cell floor
    # Detection floor: minPct is a PRE-test filter (defines the tested universe, so
    # the FDR/downloaded set match what the table shows). lfcCut/padjCut stay
    # client-side significance thresholds — filtering genes by their p-value before
    # BH would bias the correction, so those are deliberately NOT sent.
    if fe.get("minPct") is not None:
        parameters["min_pct"] = float(fe["minPct"])
    # Gene-category prefilters (scanpy's mt / ribo / hb trio). Only forwarded when
    # the builder sends them, so the kernel's defaults apply otherwise (all on).
    # See wilcoxon_np.py _GENE_CATEGORIES.
    for feKey, paramKey in (("excludeMito", "exclude_mito"),
                            ("excludeRibo", "exclude_ribo"),
                            ("excludeHemo", "exclude_hemo")):
        if feKey in fe:
            parameters[paramKey] = bool(fe[feKey])

    out = {
        "dataset": fe["dataset"],
        "pop1": pop("groupA"),
        "pop2": pop("groupB"),
        "method": method,
        "parameters": parameters,
    }
    # Absolute dataset URL the browser loaded from. The worker uses it to fetch
    # the served expression files over HTTP (see deCache.py), so a compute host
    # with no docroot can still run the job. Multiple web hosts share one queue,
    # so this must travel per-job rather than be a single worker-side setting.
    if fe.get("dataUrl"):
        out["dataUrl"] = fe["dataUrl"]
    return out


def _localRequester():
    """Who is asking, as seen by this instance: the logged-in email if there is a
    session, else the client IP. Behind Apache the client IP is the LAST
    X-Forwarded-For entry, the one our own proxy appended; earlier entries come
    from the client and can say anything."""
    user = None
    try:
        from flask_login import current_user
        if current_user and current_user.is_authenticated:
            user = getattr(current_user, "email", None) or ("user#%s" % current_user.get_id())
    except Exception:
        user = None
    xff = request.headers.get("X-Forwarded-For", "")
    remote = (xff.split(",")[-1].strip() if xff else request.remote_addr) or ""
    return {"requester": user, "remote": remote}


def _requesterKey(who):
    """The identity the per-person limit counts: the account if signed in,
    else the IP address."""
    return who.get("requester") or who.get("remote") or "unknown"


def _queueBusy(key):
    """Return a message if the queue is too full to take another job from `key`,
    else None. Counts queued and running jobs younger than DE_QUEUE_STALE_SEC,
    so a job stuck by a crash can't block anyone for long. Two submits at the
    same instant can both get in; the limits only exist to stop one person
    from filling the queue, so that's fine."""
    perUser = _cfgInt("DE_MAX_JOBS_PER_REQUESTER", 2)
    total = _cfgInt("DE_MAX_JOBS_TOTAL", 20)
    since = datetime.utcnow() - timedelta(seconds=_cfgInt("DE_QUEUE_STALE_SEC", 3600))
    live = db.session.query(DeJob).filter(DeJob.state.in_(("queued", "running")),
                                          DeJob.created_at >= since)
    nMine = live.filter(DeJob.requester == key).count() if perUser > 0 else 0
    if perUser > 0 and nMine >= perUser:
        return ("You already have %d comparisons running or waiting. "
                "Please wait for one to finish." % nMine)
    if total > 0 and live.count() >= total:
        return "The server is busy with other comparisons right now. Please try again in a few minutes."
    return None


def _dataDir(dataset):
    return dePlan.datasetDir(dataset, _cfg("DE_DATA_DIR", "/usr/local/apache/htdocs-cells"))


def _reusable(specHash, stamp):
    """The newest finished job that asked exactly this, of the same dataset
    files, with the current DE code, within the retention period; else None."""
    if stamp is None or str(_cfg("DE_REUSE", "1")).strip().lower() in ("0", "no", "off", "false"):
        return None
    since = datetime.utcnow() - timedelta(days=_cfgInt("DE_RETENTION_DAYS", 7))
    return (db.session.query(DeJob)
            .filter(DeJob.spec_hash == specHash, DeJob.state == "done",
                    DeJob.data_stamp == stamp, DeJob.result_version == dePlan.RESULT_VERSION,
                    DeJob.result.isnot(None), DeJob.created_at >= since)
            .order_by(DeJob.id.desc()).first())


def _logRow(jobId, spec, res, status, lane, reusedFrom=""):
    """The job log (jobLog.py) gets a row here for the jobs no worker sees: a
    reused result, and a job canceled before it started. Only when DE_JOB_LOG
    is set. Best-effort."""
    path = _cfg("DE_JOB_LOG")
    if not path:
        return
    try:
        if isinstance(spec, str):
            spec = json.loads(spec or "{}")
        jobLog.append(path, jobLog.row(jobId, spec, res, status, lane=lane or "slow",
                                       reusedFrom=reusedFrom))
    except (OSError, ValueError) as e:
        current_app.logger.warning("could not append to job log %s: %s", path, e)


def _logReused(jobId, stored, old):
    if not _cfg("DE_JOB_LOG"):
        return
    try:
        res = json.loads(gzip.decompress(old.result))      # for the test and source
    except Exception:
        res = {}
    res = {"method": res.get("method"), "source": res.get("source"),
           "n_pop1": old.n_pop1, "n_pop2": old.n_pop2, "n_genes": old.n_genes}
    _logRow(jobId, stored, res, "done", old.lane, reusedFrom=old.job_id)


def _submit(feSpec):
    spec = translateSpec(feSpec)
    who = _localRequester()
    key = _requesterKey(who)
    d = _dataDir(spec["dataset"])
    specHash = dePlan.specHash(spec)
    stamp = dePlan.dataStamp(d) if d else None
    newId = "de_" + secrets.token_hex(6)
    now = datetime.utcnow()
    who["submitted_at"] = now.strftime("%Y-%m-%d %H:%M:%S")
    stored = dict(spec, _meta=who)      # _meta is for the worker's job log

    # the same question about the same files was answered recently: hand back
    # a copy of that answer as this job's own (its own id, its own requester;
    # nothing of the earlier requester's is copied)
    old = _reusable(specHash, stamp)
    if old is not None:
        job = DeJob(job_id=newId, state="done", requester=key[:255],
                    remote=(who.get("remote") or "")[:100], dataset=spec["dataset"],
                    spec=json.dumps(stored), result=old.result, n_pop1=old.n_pop1, n_pop2=old.n_pop2,
                    n_genes=old.n_genes, elapsed=old.elapsed, worker="reused",
                    created_at=now, started_at=now, finished_at=now,
                    spec_hash=specHash, data_stamp=stamp, result_version=old.result_version,
                    reused_from=old.job_id, lane=old.lane)
        db.session.add(job)
        db.session.commit()
        _logReused(job.job_id, stored, old)
        return {"jobId": job.job_id, "status": "submitted"}, 200

    busy = _queueBusy(key)
    if busy:
        return {"status": "failed", "error": busy}, 429
    job = DeJob(job_id=newId, state="queued",
                requester=key[:255], remote=(who.get("remote") or "")[:100],
                dataset=spec["dataset"], spec=json.dumps(stored),
                spec_hash=specHash, lane=dePlan.lane(spec, d))
    db.session.add(job)
    db.session.commit()
    return {"jobId": job.job_id, "status": "submitted"}, 200


def _job(jobId):
    if not jobId or not isinstance(jobId, str) or len(jobId) > 32:
        return None
    return db.session.query(DeJob).filter_by(job_id=jobId).first()


def _status(jobId):
    job = _job(jobId)
    if job is None:
        return {"status": "failed", "error": "unknown jobId"}
    out = {
        "jobId": job.job_id,
        "status": job.state,
        "stage": job.stage,
        "step": job.step,
        "nSteps": job.n_steps,
        "progress": job.progress,
        "elapsed": job.elapsed,
        "error": job.error,
    }
    if job.state == "queued":
        # a fast job only waits for fast ones (the fast-lane worker takes them);
        # a slow one waits for everything ahead of it
        q = db.session.query(DeJob).filter(DeJob.state.in_(("queued", "running")),
                                           DeJob.id < job.id)
        if job.lane == "fast":
            q = q.filter(DeJob.lane == "fast")
        ahead = q.count()
        out["stage"] = ("Waiting for %d other comparison%s to finish" % (ahead, "" if ahead == 1 else "s")
                        if ahead else "Starting")
    if job.state == "done":
        res = json.loads(gzip.decompress(job.result)) if job.result else {}
        out["result"] = {
            "genes": res.get("genes", []),
            "n_pop1": res.get("n_pop1"),
            "n_pop2": res.get("n_pop2"),
            "filters": res.get("filters"),
            "method": res.get("method"),
            "requested": res.get("requested"),
            "source": res.get("source"),
            "subsampled": res.get("subsampled"),
        }
    return out


def _cancel(jobId):
    job = _job(jobId)
    if job is None:
        return {"status": "failed", "error": "unknown jobId"}
    now = datetime.utcnow()
    # a queued job is canceled here; the conditional update loses cleanly if the
    # worker took it in the meantime, and then the worker stops it instead
    n = db.session.query(DeJob).filter_by(id=job.id, state="queued").update(
        {"state": "canceled", "error": "canceled before it started", "finished_at": now},
        synchronize_session=False)
    if not n:
        db.session.query(DeJob).filter_by(id=job.id, state="running").update(
            {"cancel_requested": True}, synchronize_session=False)
    db.session.commit()
    if n:                   # a running job is logged by the worker that stops it
        _logRow(job.job_id, job.spec, {}, "canceled", job.lane)
    return {"jobId": job.job_id, "status": "canceling"}


@bp.route("", methods=["GET", "POST", "DELETE"], strict_slashes=False)
def de():
    if request.method == "POST":
        feSpec = request.get_json(force=True, silent=True) or {}
        why = _checkSpec(feSpec)
        if why:
            return jsonify({"status": "failed", "error": why}), 400
        try:
            body, code = _submit(feSpec)
        except (KeyError, TypeError, AttributeError) as e:
            return jsonify({"status": "failed", "error": "bad request (%s)" % e}), 400
        return jsonify(body), code
    if request.method == "DELETE":
        return jsonify(_cancel(request.args.get("jobId")))
    return jsonify(_status(request.args.get("jobId")))
