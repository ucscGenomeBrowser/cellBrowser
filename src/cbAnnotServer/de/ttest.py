"""
Welch's t-test for differential expression, from per-group sums (RM #38664).

Everything a t-test needs per gene is the cell count, the sum and the sum of
squares of each group, plus the nonzero count for the detection rates. Those
come either from the precomputed totals of a metadata field (deTotals.py), in
seconds and without reading the matrix, or from the matrix itself for any two
groups of cells (hand-picked cells, filtered groups).

Matches scanpy's rank_genes_groups(method="t-test"): Welch's unequal-variance
t-test on the log-space values, variance with ddof=1, two-sided p, and
Benjamini-Hochberg over the tested genes. log2FC, the means, the detection rates
and the gene filters are computed exactly as in wilcoxon_np. There is no AUC:
it needs every cell's rank, which the sums don't keep.
"""
import numpy as np
from scipy import sparse as sp
from scipy.stats import ttest_ind_from_stats

import wilcoxon_np as wnp


def stats_from_matrix(X, mask):
    """(n, sum, sumsq, nnz) per gene over the rows of X in mask."""
    rows = np.flatnonzero(np.asarray(mask, dtype=bool))
    Xm = X[rows]
    if sp.issparse(Xm):
        Xm = Xm.tocsc().astype(np.float64)
        s = np.asarray(Xm.sum(axis=0)).ravel()
        sq = np.asarray(Xm.multiply(Xm).sum(axis=0)).ravel()
        nnz = np.diff(Xm.indptr) if (Xm.data != 0).all() else np.asarray((Xm != 0).sum(axis=0)).ravel()
    else:
        Xm = np.asarray(Xm, dtype=np.float64)
        s, sq, nnz = Xm.sum(axis=0), (Xm * Xm).sum(axis=0), (Xm != 0).sum(axis=0)
    return rows.size, s, sq, nnz


def welch(statsA, statsB, var_names, params=None):
    """Two-group Welch t-test from (n, sum, sumsq, nnz) per group. Returns the
    same gene list as wilcoxon_np.wilcoxon_np, with auc None."""
    params = params or {}
    min_cells = int(params.get("min_cells", 10))
    min_gene_cells = int(params.get("min_gene_cells", 3))
    min_pct = float(params.get("min_pct", 0.0))
    n1, sA, qA, dA = statsA
    n2, sB, qB, dB = statsB
    n1, n2 = int(n1), int(n2)
    if n1 < min_cells or n2 < min_cells:
        raise ValueError("need >= %d cells per group (have %d / %d)" % (min_cells, n1, n2))
    var_names = np.asarray(var_names, dtype=object)
    sA, qA, sB, qB = (np.asarray(a, dtype=np.float64) for a in (sA, qA, sB, qB))
    dA, dB = np.asarray(dA, dtype=np.int64), np.asarray(dB, dtype=np.int64)

    meanA, meanB = sA / n1, sB / n2
    # sum of squared deviations, clipped: rounding can push a constant gene
    # a hair below zero
    varA = np.maximum(qA - n1 * meanA * meanA, 0.0) / (n1 - 1)
    varB = np.maximum(qB - n2 * meanB * meanB, 0.0) / (n2 - 1)
    pctA, pctB = dA / max(n1, 1), dB / max(n2, 1)

    keep = ~wnp._excluded_gene_mask(var_names, params)
    keep &= np.maximum(dA, dB) >= min_gene_cells
    if min_pct > 0:
        keep &= np.maximum(pctA, pctB) >= min_pct
    if not keep.any():
        keep[:] = True
    k = np.flatnonzero(keep)

    with np.errstate(divide="ignore", invalid="ignore"):
        tstat, pvals = ttest_ind_from_stats(meanA[k], np.sqrt(varA[k]), n1,
                                            meanB[k], np.sqrt(varB[k]), n2,
                                            equal_var=False)
    pvals = np.asarray(pvals, dtype=float)
    pvals[np.isnan(pvals)] = 1.0          # no variance in either group: no evidence
    padj = wnp._bh(pvals)
    lfc = np.log2((np.expm1(meanA[k]) + 1e-9) / (np.expm1(meanB[k]) + 1e-9))

    genes = []
    for j, c in enumerate(k):
        genes.append({
            "symbol": str(var_names[c]),
            "log2FC": wnp._finite(lfc[j]),
            "pValue": wnp._finite(pvals[j]),
            "pAdj": wnp._finite(padj[j]),
            "auc": None,
            "meanA": wnp._finite(meanA[c]),
            "meanB": wnp._finite(meanB[c]),
            "pctA": wnp._finite(pctA[c]),
            "pctB": wnp._finite(pctB[c]),
        })
    genes.sort(key=lambda g: (g["pAdj"] if g["pAdj"] is not None else 2.0))
    top_n = params.get("top_n")
    if top_n:
        genes = genes[:int(top_n)]
    return genes


def ttest_matrix(X, a_mask, b_mask, var_names, params=None, progress=None):
    """METHODS entry for runDeJob: Welch t-test over two groups of matrix rows."""
    genes = welch(stats_from_matrix(X, a_mask), stats_from_matrix(X, b_mask), var_names, params)
    if progress is not None:
        progress(1.0, len(genes), len(genes))
    return genes


def group_stats(cnt, s, sq, cells, idx):
    """(n, sum, sumsq, nnz) for the union of the field values at rows idx of a
    totals block (deTotals.Totals.arrays)."""
    idx = np.asarray(idx, dtype=int)
    return (int(np.asarray(cells)[idx].sum()), s[idx].sum(axis=0), sq[idx].sum(axis=0),
            cnt[idx].sum(axis=0, dtype=np.int64))


def rest_stats(cnt, s, sq, cells, idx):
    """Everything in the field except the values at idx (one-vs-rest)."""
    n, a, b, c = group_stats(cnt, s, sq, cells, np.arange(len(cells)))
    n1, a1, b1, c1 = group_stats(cnt, s, sq, cells, idx)
    return n - n1, a - a1, b - b1, c - c1
