#!/usr/bin/env python3
"""
Run one differential-expression job on the worker.

Reads a job spec, reads the dataset's expression from the cbBuild web output
(exprMatrix.bin + meta.tsv, via cbExprReader), resolves the two populations to
cell masks, dispatches to the requested compute method, and writes results and
status back to the job directory. Deliberately transport-agnostic: it only
touches the filesystem job dir, so it works whether the CB backend writes specs
directly or a thin RR bridge relays them (see differential-expression.md).

Job directory layout (all under DE_JOBS_DIR/<jobId>/):
    spec.json    - written by the enqueuer; the request
    status.json  - written here; {state, stage, elapsed, error?}
    result.json  - written here on success; {genes: [...]}

Spec shape (see plan "Job Submission API"):
    {
      "dataset":    "adipose-tissue",
      "pop1":       {"type": "field", "field": "Condition", "values": ["Diabetic"]},
      "pop2":       {"type": "field", "field": "Condition", "values": ["NonDiabetic"]},
      "method":     "wilcoxon",
      "parameters": {"min_cells": 10, "top_n": 200}
    }

Population selector types:
    field / cluster : {"field": <obs column>, "values": [...]}  (values matched as strings)
    cellIds         : {"ids": [<barcode str> ...]}   matched against the cell ids
    cellIdx         : {"idx": [<int> ...]}            positional indices into the matrix

CLI (for testing without a queue):
    runDeJob.py --spec path/to/spec.json --cbbuild-dir /path/to/docroot --out outdir
    runDeJob.py <jobId>            # uses DE_JOBS_DIR/<jobId>
"""
import argparse
import json
import os
import sys
import time
import traceback

# Cap BLAS / OpenMP threads so a single DE job can't saturate a big host. These
# must be set before numpy (hence any scipy) is imported. DE_CPU_LIMIT overrides
# the default of 20; setdefault leaves an explicitly-set value in the env alone.
_cpuLimit = os.environ.get("DE_CPU_LIMIT", "20")
for _var in ("OMP_NUM_THREADS", "OPENBLAS_NUM_THREADS", "MKL_NUM_THREADS",
             "NUMEXPR_NUM_THREADS", "VECLIB_MAXIMUM_THREADS"):
    os.environ.setdefault(_var, _cpuLimit)

import numpy as np

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import wilcoxon_np
import ttest
import deTotals
import dePlan

DE_JOBS_DIR = os.environ.get("DE_JOBS_DIR", "/cluster/home/otto/cellsServer/deJobs")
# Root of the cbBuild web output (dataset dirs with exprMatrix.bin + meta.tsv).
# This is the uniform format the frontend serves, so DE can run on any dataset a
# user can open, reading exactly what the browser shows (see cbExprReader.py).
CBBUILD_DIR = os.environ.get(
    "DE_CBBUILD_DIR", "/usr/local/apache/htdocs-cells")
# Ceiling on cells tested per group. A one-vs-rest comparison on a large atlas
# would otherwise read every cell into the group of interest's complement; even
# sparse that can be tens of GB. Above this, each group is deterministically
# thinned (evenly spaced, reproducible) before the matrix is read — Wilcoxon
# p-values and AUC are stable under this kind of subsampling. 0 disables the cap.
MAX_CELLS_PER_GROUP = int(os.environ.get("DE_MAX_CELLS_PER_GROUP", "50000"))
# /hive cache for expression fetched over HTTP (see deCache.py). Used when a job
# carries a dataUrl -- i.e. the worker runs off the web host (hgcompute-08) and
# pulls the served files instead of reading a local docroot.
DE_CACHE_DIR = os.environ.get(
    "DE_CACHE_DIR", "/hive/data/inside/cells/cbAnnotServer/exprCache")
DE_CACHE_MAX_GB = float(os.environ.get("DE_CACHE_MAX_GB", "100"))
# DE_READ_LOCAL=1: the worker runs on a web host whose docroot (DE_CBBUILD_DIR)
# holds the datasets, e.g. hgw0 or hgwdev. Every job then reads the dataset
# from there and the job's dataUrl is ignored, so nothing is downloaded and no
# cache is needed. A dataset that isn't in the docroot is an error, not a
# download. Unset: jobs with a dataUrl are fetched over HTTP (hgcompute-08).
DE_READ_LOCAL = os.environ.get("DE_READ_LOCAL", "").strip().lower() in ("1", "true", "yes", "on")

METHODS = {
    "wilcoxon": wilcoxon_np.wilcoxon_np,   # numpy/scipy kernel (no scanpy/anndata)
    "ttest": ttest.ttest_matrix,           # Welch's t-test from the matrix
}
# "auto" is the browser's default: t-test from totals when it can (see
# dePlan.usesTotals and DE_TOTALS_MIN_CELLS), Wilcoxon otherwise.
REQUESTABLE = set(METHODS) | {"auto"}


def _runFromTotals(spec, totals, plan):
    f, idxA, idxB = plan
    cnt, s, sq = totals.arrays(f)
    statsA = ttest.group_stats(cnt, s, sq, f["cells"], idxA)
    statsB = (ttest.rest_stats(cnt, s, sq, f["cells"], idxA) if idxB is None
              else ttest.group_stats(cnt, s, sq, f["cells"], idxB))
    return statsA, statsB


def datasetCbBuildDir(dataset, cbbuild_dir):
    """Return the cbBuild output dir for a dataset if it has the files we can
    read (dataset.json, exprMatrix.bin, exprMatrix.json, meta.tsv), else None.
    See dePlan.datasetDir."""
    return dePlan.datasetDir(dataset, cbbuild_dir)


def resolveDatasetDir(spec, cbbuild_dir, status=None):
    """Return a local directory holding the dataset's four cbBuild files.

    With DE_READ_LOCAL set, always the local docroot (DE_CBBUILD_DIR). Otherwise,
    if the job carries spec['dataUrl'] (the absolute dataset URL the browser
    loaded from), fetch the served files over HTTP into the cache and return
    that dir -- this is what lets the worker run on a compute host with no view
    of the web docroot. Fallback: no dataUrl, so read the local docroot."""
    if DE_READ_LOCAL:
        cbdir = datasetCbBuildDir(spec["dataset"], cbbuild_dir)
        if not cbdir:
            # the message reaches the browser, so it names no server paths
            raise ValueError("dataset %r is not on this server" % spec["dataset"])
        return cbdir
    dataUrl = spec.get("dataUrl")
    if dataUrl:
        import deCache
        maxBytes = int(DE_CACHE_MAX_GB * (1024 ** 3))
        return deCache.ensureDataset(dataUrl, DE_CACHE_DIR, maxBytes, status=status)
    cbdir = datasetCbBuildDir(spec["dataset"], cbbuild_dir)
    if not cbdir:
        raise ValueError(
            "no cbBuild expression output for dataset %r under %s "
            "(need dataset.json + exprMatrix.bin + exprMatrix.json + meta.tsv), "
            "and no dataUrl to fetch it over HTTP"
            % (spec["dataset"], cbbuild_dir))
    return cbdir


def _normField(s):
    """cbBuild sanitizes metadata field names by stripping non-alphanumerics
    (e.g. 'Characteristics[developmental stage]' -> 'Characteristicsdevelopmentalstage').
    The frontend only knows the sanitized name, so map it back to the real
    AnnData obs column by normalizing both sides the same way."""
    import re
    return re.sub(r"[^A-Za-z0-9]", "", str(s))


def resolveFieldName(obs, field, label):
    if field in obs.columns:
        return field
    nf = _normField(field)
    for c in obs.columns:
        if _normField(c) == nf:
            return c
    raise ValueError("%s: field %r not in dataset metadata" % (label, field))


def _filterMask(obs, filt, label):
    """Boolean mask for a metadata restriction: {field, values:[...]} (multi-value)
    or {field, value} (single, back-compat)."""
    field = resolveFieldName(obs, filt["field"], label)
    if filt.get("values") is not None:
        wanted = set(str(v) for v in filt["values"])
        return obs[field].astype(str).isin(wanted).to_numpy()
    value = str(filt.get("value", ""))
    return obs[field].astype(str).eq(value).to_numpy()


def resolvePopulation(obs, sel, label):
    """Turn a population selector into a boolean mask over the cells in `obs`
    (a DataFrame whose index is the cell ids, in matrix order).
    An optional sel["filter"] = {field, value} narrows the population to cells
    also matching that metadata field (the per-group cross-field restriction)."""
    n_obs = len(obs)
    stype = sel.get("type", "field")

    if stype in ("field", "cluster"):
        field = resolveFieldName(obs, sel["field"], label)
        wanted = set(str(v) for v in sel["values"])
        mask = obs[field].astype(str).isin(wanted).to_numpy()

    elif stype == "cellIds":
        wanted = set(str(x) for x in sel["ids"])
        names = obs.index.astype(str)
        mask = np.array([n in wanted for n in names], dtype=bool)
        found = int(mask.sum())
        if found != len(wanted):
            # partial matches usually mean a barcode-suffix mismatch — surface it
            raise ValueError(
                "%s: matched %d of %d cell ids (barcode format mismatch?)"
                % (label, found, len(wanted)))

    elif stype == "cellIdx":
        idx = np.asarray(sel["idx"], dtype=int)
        if idx.min() < 0 or idx.max() >= n_obs:
            raise ValueError("%s: cell index out of range" % label)
        mask = np.zeros(n_obs, dtype=bool)
        mask[idx] = True

    else:
        raise ValueError("%s: unknown selector type %r" % (label, stype))

    group = _groupName(label)
    if not mask.any():
        if stype in ("field", "cluster"):
            raise ValueError("%s: no cells have %s" % (group, _descSel(sel["field"], sel["values"])))
        raise ValueError("%s: no cells match the selection" % group)

    filt = sel.get("filter")
    if filt and filt.get("field"):
        n = int(mask.sum())
        mask = mask & _filterMask(obs, filt, label)
        if not mask.any():
            base = (" with " + _descSel(sel["field"], sel["values"])) if stype in ("field", "cluster") else ""
            raise ValueError(
                "%s: none of the %d cells%s also have %s. Remove that filter or "
                "pick a value that overlaps the group."
                % (group, n, base, _descFilter(filt)))
    return mask


def _groupName(label):
    """pop1/pop2 are the names in the spec; the user sees Group A/Group B."""
    return {"pop1": "Group A", "pop2": "Group B"}.get(label, label)


def _descSel(field, values, maxShown=5):
    """'Field = v1 or v2', shortened for long value lists, for error messages."""
    vals = [str(v) for v in values]
    shown = " or ".join(vals[:maxShown])
    if len(vals) > maxShown:
        shown += " (and %d more)" % (len(vals) - maxShown)
    return "%s = %s" % (field, shown)


def _descFilter(filt):
    vals = filt["values"] if filt.get("values") is not None else [filt.get("value", "")]
    return _descSel(filt["field"], vals)


def _writeResult(outdir, spec, genes, method, requested, source, n1, n2, t1, t2, stamp):
    result = {
        "resultVersion": dePlan.RESULT_VERSION,   # the code that made it
        "dataStamp": stamp,         # the dataset files it was made from
        "dataset": spec["dataset"],
        "method": method,           # the test that ran: wilcoxon | ttest
        "requested": requested,     # what was asked for: auto | wilcoxon | ttest
        "source": source,           # totals (precomputed group sums) | matrix
        "n_pop1": int(n1),          # cells selected
        "n_pop2": int(n2),
        "n_tested1": int(t1),       # cells actually tested (after any thinning)
        "n_tested2": int(t2),
        "subsampled": bool(n1 > t1 or n2 > t2),
        "filters": wilcoxon_np.resolve_filters(spec.get("parameters")),
        "genes": genes,
    }
    tmp = os.path.join(outdir, "result.json.tmp")
    with open(tmp, "w") as fh:
        json.dump(result, fh)
    os.replace(tmp, os.path.join(outdir, "result.json"))


def writeStatus(outdir, **kw):
    tmp = os.path.join(outdir, "status.json.tmp")
    with open(tmp, "w") as fh:
        json.dump(kw, fh)
    os.replace(tmp, os.path.join(outdir, "status.json"))  # atomic


def _resolveBothPops(obs, spec):
    """Resolve pop1/pop2 selectors to boolean masks over the cells in `obs`."""
    pop1 = resolvePopulation(obs, spec["pop1"], "pop1")
    p2 = spec["pop2"]
    if p2 == "rest" or (isinstance(p2, dict) and p2.get("type") == "rest"):
        # one-vs-rest: everything not in pop1, optionally within a filter
        pop2 = ~pop1
        filt = p2.get("filter") if isinstance(p2, dict) else None
        if filt and filt.get("field"):
            pop2 = pop2 & _filterMask(obs, filt, "pop2")
        if not pop2.any():
            if filt and filt.get("field"):
                raise ValueError("Group B (all other cells): no cells outside Group A "
                                 "have %s" % _descFilter(filt))
            raise ValueError("Group B (all other cells): Group A already has every cell")
    else:
        pop2 = resolvePopulation(obs, p2, "pop2")
    return pop1, pop2


def _thinMask(mask, cap):
    """Deterministically subsample a boolean mask down to at most `cap` True
    cells, evenly spaced over the selected positions (reproducible, no RNG).
    Returns (thinned_mask, full_count)."""
    idx = np.flatnonzero(mask)
    full = idx.size
    if cap and full > cap:
        pick = idx[np.linspace(0, full - 1, cap).astype(int)]
        thin = np.zeros_like(mask)
        thin[pick] = True
        return thin, full
    return mask, full


def runJob(spec, outdir, cbbuild_dir=CBBUILD_DIR,
           max_cells=MAX_CELLS_PER_GROUP):
    t0 = time.time()

    NSTEPS = 4

    def status(state, stage=None, step=None, progress=None, error=None):
        writeStatus(outdir, state=state, stage=stage, step=step, nSteps=NSTEPS,
                    progress=progress, elapsed=round(time.time() - t0, 2), error=error)

    try:
        status("running", "Loading dataset", 1)
        requested = spec.get("method", "wilcoxon")
        if requested not in REQUESTABLE:
            raise ValueError("unknown method %r" % requested)

        # Read the uniform cbBuild binary matrix — the same files (and numbers)
        # the frontend serves, so DE runs on any dataset a user can open. Fetch
        # them over HTTP into the /hive cache (or read a local docroot), then
        # resolve populations from meta.tsv and read only the pop1|pop2 union.
        cbdir = resolveDatasetDir(
            spec, cbbuild_dir,
            status=lambda msg: status("running", msg, 1))

        # Precomputed totals: a t-test without reading meta.tsv or the matrix
        stamp = dePlan.dataStamp(cbdir)       # recorded with the result, for reuse
        if requested in ("auto", "ttest"):
            totals = deTotals.Totals.load(cbdir)
            if totals is not None and dePlan.usesTotals(spec, totals.index):
                plan = dePlan.totalsPlan(spec, totals.index)
                status("running", "Testing genes (precomputed group totals)", 4)
                statsA, statsB = _runFromTotals(spec, totals, plan)
                import cbExprReader as cer
                r = cer.CbExprReader(cbdir)
                var_names = list(r.geneSyms)
                r.close()
                genes = ttest.welch(statsA, statsB, var_names, spec.get("parameters"))
                _writeResult(outdir, spec, genes, method="ttest", requested=requested,
                             source="totals", n1=statsA[0], n2=statsB[0],
                             t1=statsA[0], t2=statsB[0], stamp=stamp)
                status("done")
                return 0
        method = "wilcoxon" if requested == "auto" else requested

        import cbExprReader as cer
        reader = cer.CbExprReader(cbdir)
        try:
            _cellIds, obs = reader.readMeta()
        finally:
            reader.close()

        status("running", "Resolving populations", 2)
        pop1, pop2 = _resolveBothPops(obs, spec)
        # Thin each group before reading so the union we read stays bounded.
        cap = int((spec.get("parameters") or {}).get(
            "max_cells_per_group", max_cells))
        t1, full1 = _thinMask(pop1, cap)
        t2, full2 = _thinMask(pop2, cap)
        union = np.flatnonzero(t1 | t2)

        status("running", "Loading expression", 3)
        X, var_names = cer.readExpr(cbdir, cellIdx=union)
        m1 = t1[union]
        m2 = t2[union]

        status("running", "Testing genes", 4, progress=0.0)
        # throttled progress writer for the (potentially slow) rank loop
        last = [0.0]

        def onGeneProgress(frac, done, total):
            now = time.time()
            if frac < 1.0 and now - last[0] < 0.7:
                return
            last[0] = now
            status("running", "Testing genes (%s of %s)" % (
                format(done, ","), format(total, ",")), 4, progress=frac)

        genes = METHODS[method](X, m1, m2, var_names, spec.get("parameters"),
                                progress=onGeneProgress)
        n1, n2 = full1, full2

        _writeResult(outdir, spec, genes, method=method, requested=requested,
                     source="matrix", n1=n1, n2=n2,
                     t1=int(m1.sum()), t2=int(m2.sum()), stamp=stamp)

        status("done")
        return 0
    except Exception as e:
        sys.stderr.write(traceback.format_exc())
        status("failed", error=str(e))
        return 1


def main():
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("jobId", nargs="?", help="job id under DE_JOBS_DIR")
    ap.add_argument("--spec", help="path to spec.json (overrides jobId lookup)")
    ap.add_argument("--out", help="output dir (default: the spec's dir)")
    ap.add_argument("--cbbuild-dir", default=CBBUILD_DIR,
                    help="root of cbBuild web output (dataset dirs)")
    args = ap.parse_args()

    if args.spec:
        specpath = args.spec
        outdir = args.out or os.path.dirname(os.path.abspath(specpath))
    elif args.jobId:
        outdir = args.out or os.path.join(DE_JOBS_DIR, args.jobId)
        specpath = os.path.join(outdir, "spec.json")
    else:
        ap.error("give a jobId or --spec")

    with open(specpath) as fh:
        spec = json.load(fh)
    os.makedirs(outdir, exist_ok=True)
    sys.exit(runJob(spec, outdir, args.cbbuild_dir))


if __name__ == "__main__":
    main()
