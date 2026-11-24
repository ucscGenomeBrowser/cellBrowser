#!/usr/bin/env python3
"""
Precomputed per-group totals for fast differential expression (RM #38664).

For every categorical metadata field of a dataset (an "enum" field in
dataset.json with 2 to --max-values values), and every value of that field,
store per gene:
    nnz    cells with a nonzero value          (uint32)
    sum    sum of the values                   (float64)
    sumsq  sum of the squared values           (float64)
With these, comparing two groups of one field ("cluster A vs cluster B", or
"A vs all other cells") needs no pass over the matrix: a Welch t-test, the
fold change and the detection rates all come from the sums (see ttest.py).

Values are the ones the DE worker tests: the matrix as stored for float
matrices, and normalize_total(1e4) + log1p for integer (raw count) matrices,
the same transform cbExprReader.readExpr applies.

Output, next to exprMatrix.bin unless --out says otherwise:
    deTotals.json   which fields and values, cell counts, where each field's
                    block is, and the size and mtime of exprMatrix.bin and
                    meta.tsv it was made from, so a rebuilt dataset is noticed
    deTotals.bin    one zlib block per field: nnz, then sum, then sumsq, each a
                    (values x genes) array, little-endian

Usage:
    deTotals.py DATASETDIR [--out DIR] [--procs N] [--max-values 1000] [--force]
The genes are split over --procs processes (default 16). On whole-brain-perturb
(6.3M cells, 19k genes, 8 fields) that takes a few minutes.
"""
import argparse
import json
import multiprocessing
import os
import re
import sys
import time
import zlib

import numpy as np

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import cbExprReader as cer  # noqa: E402

FORMAT_VERSION = 1
TARGET_SUM = 1e4
JSON_NAME = "deTotals.json"
BIN_NAME = "deTotals.bin"


def normField(s):
    """cbBuild's sanitized field name (see runDeJob._normField)."""
    return re.sub(r"[^A-Za-z0-9]", "", str(s))


def fileStamp(path):
    st = os.stat(path)
    return {"size": st.st_size, "mtime": int(st.st_mtime)}


def sourceStamps(datasetDir):
    return {name: fileStamp(os.path.join(datasetDir, name))
            for name in ("exprMatrix.bin", "exprMatrix.json", "meta.tsv")}


def pickFields(conf, obs, maxValues):
    """The enum fields to total: [(name, column, codes, values)]. name is the
    dataset.json field name the browser sends; column is the meta.tsv column."""
    byNorm = {}
    for col in obs.columns[1:]:
        byNorm.setdefault(normField(col), col)
    out = []
    for f in conf.get("metaFields", []):
        if f.get("type") != "enum":
            continue
        n = int(f.get("diffValCount") or 0)
        if n < 2 or n > maxValues:
            continue
        col = f["name"] if f["name"] in obs.columns else byNorm.get(normField(f["name"]))
        if col is None:
            continue
        codes, uniques = _factorize(obs[col])
        if len(uniques) < 2 or len(uniques) > maxValues:
            continue
        out.append((f["name"], col, codes, uniques))
    return out


def _factorize(series):
    import pandas as pd
    codes, uniques = pd.factorize(series.astype(str), sort=True)
    return codes.astype(np.intp), [str(u) for u in uniques]


# -- worker processes (forked, so they share the module globals below) -------

_G = {}


def _cellTotals(rng):
    """Per-cell sums over genes lo..hi (pass 1, integer matrices only)."""
    lo, hi = rng
    r = cer.CbExprReader(_G["dir"])
    acc = np.zeros(r.sampleCount, dtype=np.float64)
    try:
        for key in r.geneKeys[lo:hi]:
            vec = r.readGene(key)
            nz = np.flatnonzero(vec)
            acc[nz] += vec[nz]
    finally:
        r.close()
    return acc


def _geneTotals(rng):
    """nnz, sum and sumsq per field value for genes lo..hi (pass 2)."""
    lo, hi = rng
    fields, inv = _G["fields"], _G["inv"]
    r = cer.CbExprReader(_G["dir"])
    n = hi - lo
    out = [(np.zeros((len(vals), n), np.uint32), np.zeros((len(vals), n)), np.zeros((len(vals), n)))
           for (_name, _col, _codes, vals) in fields]
    try:
        for j, key in enumerate(r.geneKeys[lo:hi]):
            vec = r.readGene(key)
            nz = np.flatnonzero(vec)
            x = vec[nz]
            if inv is not None:
                # same float32 arithmetic as cbExprReader._normalize_total_log1p
                x = np.log1p(x.astype(np.float32) * inv[nz])
            x = x.astype(np.float64)
            x2 = x * x
            for (cnt, s, sq), (_name, _col, codes, vals) in zip(out, fields):
                c = codes[nz]
                V = len(vals)
                cnt[:, j] = np.bincount(c, minlength=V)
                s[:, j] = np.bincount(c, weights=x, minlength=V)
                sq[:, j] = np.bincount(c, weights=x2, minlength=V)
    finally:
        r.close()
    return lo, out


def _ranges(nGenes, procs):
    step = max(1, (nGenes + procs * 4 - 1) // (procs * 4))   # ~4 chunks per process
    return [(lo, min(lo + step, nGenes)) for lo in range(0, nGenes, step)]


def build(datasetDir, outDir=None, procs=16, maxValues=1000, log=print):
    outDir = outDir or datasetDir
    t0 = time.time()
    r = cer.CbExprReader(datasetDir)
    try:
        _cellIds, obs = r.readMeta()
        conf, nGenes, dtype, nCells = r.conf, len(r.geneKeys), r.dtype, r.sampleCount
        geneKeys = list(r.geneKeys)
    finally:
        r.close()
    stamps = sourceStamps(datasetDir)
    fields = pickFields(conf, obs, maxValues)
    del obs
    if not fields:
        log("no enum fields with 2-%d values; nothing to do" % maxValues)
        return None
    log("%d cells, %d genes, fields: %s" % (nCells, nGenes,
        ", ".join("%s (%d)" % (f[0], len(f[3])) for f in fields)))

    normalize = cer._should_normalize(dtype, "auto")
    _G.update(dir=datasetDir, fields=fields, inv=None)
    ranges = _ranges(nGenes, procs)
    ctx = multiprocessing.get_context("fork")

    if normalize:
        log("integer matrix: summing each cell's counts first")
        with ctx.Pool(procs) as pool:
            rowSum = np.zeros(nCells, dtype=np.float64)
            for part in pool.imap_unordered(_cellTotals, ranges):
                rowSum += part
        rowSum = rowSum.astype(np.float32)
        inv = np.zeros(nCells, dtype=np.float32)
        ok = rowSum > 0
        inv[ok] = (TARGET_SUM / rowSum[ok]).astype(np.float32)
        _G["inv"] = inv
        log("  done, %.0fs" % (time.time() - t0))

    totals = [(np.zeros((len(f[3]), nGenes), np.uint32), np.zeros((len(f[3]), nGenes)),
               np.zeros((len(f[3]), nGenes))) for f in fields]
    done = 0
    with ctx.Pool(procs) as pool:
        for lo, parts in pool.imap_unordered(_geneTotals, ranges):
            n = parts[0][0].shape[1]
            for (cnt, s, sq), (pc, ps, psq) in zip(totals, parts):
                cnt[:, lo:lo + n] = pc
                s[:, lo:lo + n] = ps
                sq[:, lo:lo + n] = psq
            done += n
            log("  %d of %d genes, %.0fs" % (done, nGenes, time.time() - t0))

    # write the blocks, then the index; both via temp names so a reader never
    # sees a half-written pair
    binTmp = os.path.join(outDir, BIN_NAME + ".tmp")
    meta = []
    off = 0
    with open(binTmp, "wb") as fh:
        for (cnt, s, sq), (name, col, codes, vals) in zip(totals, fields):
            raw = (cnt.astype("<u4").tobytes() + s.astype("<f8").tobytes()
                   + sq.astype("<f8").tobytes())
            blob = zlib.compress(raw, 6)
            fh.write(blob)
            meta.append({"name": name, "column": col, "values": vals,
                         "cells": np.bincount(codes, minlength=len(vals)).tolist(),
                         "offset": off, "length": len(blob)})
            off += len(blob)
    index = {
        "version": FORMAT_VERSION,
        "nCells": nCells,
        "nGenes": nGenes,
        "firstGene": geneKeys[0], "lastGene": geneKeys[-1],
        "values": ("normalize_total(%g)+log1p" % TARGET_SUM) if normalize else "as stored",
        "source": stamps,
        "fields": meta,
        "made": time.strftime("%Y-%m-%d %H:%M:%S"),
    }
    jsonTmp = os.path.join(outDir, JSON_NAME + ".tmp")
    with open(jsonTmp, "w") as fh:
        json.dump(index, fh)
    os.replace(binTmp, os.path.join(outDir, BIN_NAME))
    os.replace(jsonTmp, os.path.join(outDir, JSON_NAME))
    log("wrote %s (%.1f MB), %.0fs" % (os.path.join(outDir, BIN_NAME), off / 1e6, time.time() - t0))
    return index


# -- reading (the DE worker) ----------------------------------------------------

class Totals:
    """Read side. load() returns None unless the files exist and were made from
    the dataset's current exprMatrix.bin, exprMatrix.json and meta.tsv."""

    def __init__(self, path, index):
        self.path = path
        self.index = index

    @classmethod
    def load(cls, datasetDir, totalsDir=None):
        d = totalsDir or datasetDir
        jp, bp = os.path.join(d, JSON_NAME), os.path.join(d, BIN_NAME)
        if not (os.path.exists(jp) and os.path.exists(bp)):
            return None
        try:
            with open(jp) as fh:
                index = json.load(fh)
            if index.get("version") != FORMAT_VERSION:
                return None
            if index.get("source") != sourceStamps(datasetDir):
                return None
        except (OSError, ValueError):
            return None
        return cls(bp, index)

    def field(self, name):
        """The stored field matching a field name or meta.tsv column, or None."""
        want = normField(name)
        for f in self.index["fields"]:
            if f["name"] == name or f["column"] == name:
                return f
        for f in self.index["fields"]:
            if normField(f["name"]) == want or normField(f["column"]) == want:
                return f
        return None

    def arrays(self, f):
        """(nnz, sum, sumsq), each (values x genes)."""
        with open(self.path, "rb") as fh:
            fh.seek(f["offset"])
            raw = zlib.decompress(fh.read(f["length"]))
        V, G = len(f["values"]), self.index["nGenes"]
        k = V * G
        cnt = np.frombuffer(raw, dtype="<u4", count=k).reshape(V, G)
        s = np.frombuffer(raw, dtype="<f8", count=k, offset=4 * k).reshape(V, G)
        sq = np.frombuffer(raw, dtype="<f8", count=k, offset=12 * k).reshape(V, G)
        return cnt, s, sq


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("datasetDir")
    ap.add_argument("--out", help="write here instead of the dataset dir")
    ap.add_argument("--procs", type=int, default=16)
    ap.add_argument("--max-values", type=int, default=1000)
    ap.add_argument("--force", action="store_true", help="rebuild even if up to date")
    args = ap.parse_args()
    if not args.force and Totals.load(args.datasetDir, args.out) is not None:
        print("%s: up to date" % args.datasetDir)
        return
    build(args.datasetDir, args.out, args.procs, args.max_values)


if __name__ == "__main__":
    main()
