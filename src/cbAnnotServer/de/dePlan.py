"""
Decisions about a DE job that both the web service and the worker make, with
nothing but the standard library (the web service has no numpy). RM #38664.

  - where a dataset lives under a docroot, and a stamp of its files
  - whether the precomputed totals (deTotals.py) can answer a comparison
  - the lane a job goes in (fast or slow)
  - the hash that says two jobs asked exactly the same question

RESULT_VERSION goes into every result. Bump it whenever a change to the DE code
changes what a job returns, so results from older code are never reused.
"""
import hashlib
import json
import os
import re

RESULT_VERSION = "1"

TOTALS_JSON = "deTotals.json"
TOTALS_BIN = "deTotals.bin"
TOTALS_FORMAT = 1

# "auto" uses the totals only on datasets at least this big (see runDeJob)
TOTALS_MIN_CELLS = int(os.environ.get("DE_TOTALS_MIN_CELLS", "1000000"))
# a Wilcoxon job on a dataset up to this many cells takes seconds: fast lane
FAST_MAX_CELLS = int(os.environ.get("DE_FAST_MAX_CELLS", "200000"))

SOURCE_FILES = ("exprMatrix.bin", "exprMatrix.json", "meta.tsv")


def normField(s):
    """cbBuild's sanitized field name: non-alphanumerics stripped."""
    return re.sub(r"[^A-Za-z0-9]", "", str(s))


def datasetDir(dataset, root):
    """The dataset's dir under root if it has the files DE reads, else None.
    Dataset names may be nested (a/b). Checks the name, not the resolved path:
    some datasets in the docroot are symlinks to directories elsewhere."""
    if not root or not isinstance(dataset, str) or not dataset:
        return None
    if os.path.isabs(dataset) or ".." in dataset.split("/"):
        return None
    d = os.path.join(root, dataset)
    need = ("dataset.json",) + SOURCE_FILES
    if all(os.path.isfile(os.path.join(d, f)) for f in need):
        return d
    return None


def _stamp(path):
    st = os.stat(path)
    return {"size": st.st_size, "mtime": int(st.st_mtime)}


def sourceStamps(d):
    """Size and mtime of the files the matrix and metadata come from."""
    return {name: _stamp(os.path.join(d, name)) for name in SOURCE_FILES}


def dataStamp(d):
    """One string for everything a result can depend on in the dataset dir:
    the source files, plus the totals index when there is one (it decides
    whether "auto" runs a t-test, and from which numbers)."""
    st = sourceStamps(d)
    tj = os.path.join(d, TOTALS_JSON)
    if os.path.isfile(tj):
        st[TOTALS_JSON] = _stamp(tj)
    return json.dumps(st, sort_keys=True, separators=(",", ":"))


def readTotalsIndex(d, datasetDir=None):
    """deTotals.json in d if it exists, has the current format, and was made
    from the dataset's current files (the dataset in datasetDir, default d);
    else None."""
    jp, bp = os.path.join(d, TOTALS_JSON), os.path.join(d, TOTALS_BIN)
    if not (os.path.isfile(jp) and os.path.isfile(bp)):
        return None
    try:
        with open(jp) as fh:
            index = json.load(fh)
        if (index.get("version") != TOTALS_FORMAT
                or index.get("source") != sourceStamps(datasetDir or d)):
            return None
    except (OSError, ValueError):
        return None
    return index


def findField(index, name):
    """The totals field matching a dataset.json field name or meta.tsv column."""
    for f in index["fields"]:
        if f["name"] == name or f["column"] == name:
            return f
    want = normField(name)
    for f in index["fields"]:
        if normField(f["name"]) == want or normField(f["column"]) == want:
            return f
    return None


def _plainFieldSel(sel):
    if not isinstance(sel, dict) or sel.get("type", "field") not in ("field", "cluster"):
        return None
    f = sel.get("filter")
    if f and f.get("field"):
        return None
    return sel


def _isRest(p):
    return p == "rest" or (isinstance(p, dict) and p.get("type") == "rest")


def totalsPlan(spec, index):
    """If the totals can answer this comparison, return (field, idxA, idxB),
    idxB None for one-vs-rest; else None. Both groups must be values of the
    same field, unfiltered, with no value in both, and every value must be in
    the totals (an unknown value means the labels don't line up)."""
    if index is None:
        return None
    a = _plainFieldSel(spec.get("pop1"))
    if a is None:
        return None
    f = findField(index, a.get("field"))
    if f is None:
        return None
    pos = {v: i for i, v in enumerate(f["values"])}
    want = [str(v) for v in a.get("values") or []]
    if not want or any(v not in pos for v in want):
        return None
    idxA = sorted(set(pos[v] for v in want))
    p2 = spec.get("pop2")
    if _isRest(p2):
        if isinstance(p2, dict) and (p2.get("filter") or {}).get("field"):
            return None
        return f, idxA, None
    b = _plainFieldSel(p2)
    if b is None or findField(index, b.get("field")) is not f:
        return None
    wantB = [str(v) for v in b.get("values") or []]
    if not wantB or any(v not in pos for v in wantB):
        return None
    idxB = sorted(set(pos[v] for v in wantB))
    if set(idxA) & set(idxB):
        return None
    return f, idxA, idxB


def usesTotals(spec, index):
    """Whether runDeJob will answer this job from the totals."""
    method = spec.get("method", "wilcoxon")
    if method not in ("auto", "ttest") or totalsPlan(spec, index) is None:
        return False
    return method == "ttest" or index["nCells"] >= TOTALS_MIN_CELLS


def lane(spec, d):
    """"fast" for a job that takes seconds (answered from the totals, or a
    small dataset), else "slow". Unknown (no local copy of the dataset): slow."""
    if d is None:
        return "slow"
    if usesTotals(spec, readTotalsIndex(d)):
        return "fast"
    try:
        with open(os.path.join(d, "dataset.json")) as fh:
            n = int(json.load(fh).get("sampleCount") or 0)
    except (OSError, ValueError):
        return "slow"
    return "fast" if 0 < n <= FAST_MAX_CELLS else "slow"


def specHash(spec):
    """Hash of everything in the worker spec that can change the result. The
    "_meta" block (who asked, when) is left out; everything else, including the
    order of the values in a group, counts, so only exactly the same request
    matches."""
    s = {k: v for k, v in spec.items() if k != "_meta"}
    blob = json.dumps(s, sort_keys=True, separators=(",", ":"), ensure_ascii=False)
    return hashlib.sha256(blob.encode("utf-8")).hexdigest()
