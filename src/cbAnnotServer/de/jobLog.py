"""
The DE job log (RM #38664): one tab-separated row per finished comparison, for
looking back at how the tool is used. The worker writes a row for every job it
runs; the web service writes one for every result it hands back from an earlier
identical job (reuse), which never reaches a worker. Where both run on one
machine they share the file, so each row is written under a lock.

Columns:
  timestamp    when the job ended (server local time)
  jobId
  requester    signed-in email, if any
  remote       the client's address
  dataset
  field        the metadata field the groups come from
  groupA, groupB   the values, "cells:N" for hand-picked cells, "rest"; a
               filter is shown as " [field=value]"
  requested    the test asked for: auto, wilcoxon or ttest
  n_pop1, n_pop2   cells in each group
  n_genes      genes in the result
  runtime_s    seconds the job ran; empty for a reused result
  status       done; failed (an error); timeout (ran past the limit); canceled
               (by the user, before or while it ran); expired (waited in the
               queue too long); interrupted (its worker died mid-job)
  test         the test that ran: wilcoxon or ttest
  source       matrix (read the expression matrix) or totals (precomputed sums)
  lane         fast or slow
  reused_from  for a reused result, the job whose answer it is

Standard library only: the web service has no numpy.
"""
import fcntl
import os
import time

COLUMNS = ("timestamp", "jobId", "requester", "remote", "dataset", "field",
           "groupA", "groupB", "requested", "n_pop1", "n_pop2", "n_genes",
           "runtime_s", "status", "test", "source", "lane", "reused_from")
HEADER = "\t".join(COLUMNS)


def popField(p):
    return p.get("field", "") if isinstance(p, dict) else ""


def popSummary(p):
    """Compact human summary of a population selector for the log."""
    if p == "rest":
        return "rest"
    if isinstance(p, dict):
        if p.get("type") == "rest":
            s = "rest"
        elif p.get("type") == "cellIds" or "ids" in p:
            s = "cells:%d" % len(p.get("ids", []))
        else:
            s = "+".join(str(v) for v in p.get("values", []))
        f = p.get("filter")
        if f and f.get("field"):
            val = ("+".join(str(v) for v in f["values"])
                   if f.get("values") is not None else f.get("value"))
            s += " [%s=%s]" % (f.get("field"), val)
        return s
    return ""


def _tsv(v):
    return str(v).replace("\t", " ").replace("\r", " ").replace("\n", " ")


def row(jobId, spec, res, status, runtime_s=None, lane="", reusedFrom=""):
    """The columns for one job. spec is the worker spec (with its _meta block),
    res the result dict (empty if the job produced none)."""
    meta = spec.get("_meta") or {}
    p1, p2 = spec.get("pop1"), spec.get("pop2")
    genes = res.get("genes")
    return [
        time.strftime("%Y-%m-%d %H:%M:%S"),
        jobId,
        meta.get("requester") or "",
        meta.get("remote") or "",
        spec.get("dataset") or "",
        popField(p1) or popField(p2) or "",
        popSummary(p1),
        popSummary(p2),
        spec.get("method") or "",
        res.get("n_pop1", ""),
        res.get("n_pop2", ""),
        len(genes) if isinstance(genes, list) else res.get("n_genes", ""),
        "" if runtime_s is None else "%.2f" % runtime_s,
        status,
        res.get("method") or "",
        res.get("source") or "",
        lane or "",
        reusedFrom or "",
    ]


def append(path, cols):
    """Append one row to the log at path, with the header if the file is new or
    empty (logrotate's copytruncate leaves it empty). A file with different
    columns, from older code, is renamed aside first rather than mixed in.
    Raises OSError; callers treat logging as best-effort."""
    line = "\t".join(_tsv(c) for c in cols) + "\n"
    for _ in range(3):
        with open(path, "a+") as fh:
            fcntl.flock(fh, fcntl.LOCK_EX)
            try:
                if os.fstat(fh.fileno()).st_ino != os.stat(path).st_ino:
                    continue                 # renamed while we waited: open it again
            except FileNotFoundError:
                continue
            if os.fstat(fh.fileno()).st_size:
                fh.seek(0)
                if fh.readline().rstrip("\n") != HEADER:
                    base, ext = os.path.splitext(path)
                    os.rename(path, "%s-oldcolumns-%s%s" % (base, time.strftime("%Y%m%d-%H%M%S"), ext))
                    continue
            else:
                fh.write(HEADER + "\n")
            fh.write(line)               # "a+": writes always go to the end
            return
    raise OSError("%s: could not get a stable file to append to" % path)
