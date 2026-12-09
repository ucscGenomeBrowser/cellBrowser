/*
 * cbCompare.js - compare the clusters of two Cell Browser datasets by the overlap of their marker genes.
 *
 * Pure functions, no DOM: loads in the browser as the global "cbCompare" and in Node with require().
 * The user interface is in cellBrowser.js (search for "Compare datasets").
 *
 * TODO, not in this version:
 * - same-cell comparison of two annotation fields of one dataset (a plain cross-tabulation)
 * - correlation of the mean expression profiles of the clusters (needs new cbBuild output)
 * - real ortholog mapping (Ensembl one-to-one tables) instead of upper-casing the symbols, see normGene()
 */
"use strict";

var cbCompare = (function () {

    function normGene(id) {
        /* normalize a gene identifier so that the two datasets can be matched:
         * "ENSG00000123.5|SYMBOL" -> "SYMBOL", "ENSG00000123.5" -> "ENSG00000123", then upper case.
         * CRUDE ORTHOLOG SHORTCUT: upper-casing makes the mouse symbol Mog match the human MOG. This works for most
         * one-to-one orthologs with the same name, it does not know about renamed or duplicated genes. */
        if (id===null || id===undefined)
            return "";
        let s = String(id).trim();
        if (s.indexOf("|")!==-1) {
            let parts = s.split("|");
            s = parts[parts.length-1]!=="" ? parts[parts.length-1] : parts[0];
        }
        // strip the version of Ensembl-style accessions: ENSG00000141510.16, ENSMUSG00000059552.4
        if (/^ENS[A-Z]*[GTP]\d+\.\d+$/.test(s))
            s = s.replace(/\.\d+$/, "");
        return s.toUpperCase();
    }

    function topGenesFromRows(rows, n) {
        /* rows: parsed marker table, rows[0] is the header ("id", "symbol", "<score>|float", ...).
         * Returns the first n distinct normalized genes, in the order of the file (cbBuild sorted them by score).
         * If there is a log fold change column, genes with logFC <= 0 are skipped: Seurat's FindAllMarkers also
         * reports genes that go down in the cluster, they are not markers of it. cbBuild does the same for its
         * five "top markers". */
        if (!rows || rows.length < 2)
            return [];
        let header = rows[0].map(function (h) { return String(h).split("|")[0]; });
        let symIdx = header.indexOf("symbol");
        let idIdx = header.indexOf("id");
        let fcIdx = -1;
        for (let i = 0; i < header.length; i++)
            if (/log.*fc/i.test(header[i])) { fcIdx = i; break; }
        let out = [], seen = new Set();
        for (let r = 1; r < rows.length && out.length < n; r++) {
            let row = rows[r];
            if (!row || row.length < 2)
                continue;
            if (fcIdx!==-1) {
                let fc = parseFloat(row[fcIdx]);
                if (!(fc > 0))
                    continue;
            }
            let g = normGene(symIdx!==-1 && row[symIdx] ? row[symIdx] : row[idIdx!==-1 ? idIdx : 0]);
            if (g==="" || seen.has(g))
                continue;
            seen.add(g);
            out.push(g);
        }
        return out;
    }

    // ---- log-space hypergeometric tail ----

    var LANCZOS = [0.99999999999980993, 676.5203681218851, -1259.1392167224028, 771.32342877765313,
        -176.61502916214059, 12.507343278686905, -0.13857109526572012, 9.9843695780195716e-6, 1.5056327351493116e-7];

    function lgamma(x) {
        if (x < 0.5)
            return Math.log(Math.PI / Math.abs(Math.sin(Math.PI * x))) - lgamma(1 - x);
        x -= 1;
        let a = LANCZOS[0];
        let t = x + 7.5;
        for (let i = 1; i < 9; i++)
            a += LANCZOS[i] / (x + i);
        return 0.5 * Math.log(2 * Math.PI) + (x + 0.5) * Math.log(t) - t + Math.log(a);
    }

    function lchoose(n, k) {
        return lgamma(n + 1) - lgamma(k + 1) - lgamma(n - k + 1);
    }

    function hyperLogTail(k, M, K, n) {
        /* natural log of P(X >= k) for X ~ Hypergeometric(population M, K successes, n draws).
         * Summed in log space (log-sum-exp), so tiny p-values do not underflow to 0. */
        let lo = Math.max(k, 0, n - (M - K));
        let hi = Math.min(K, n);
        if (lo > hi)
            return -Infinity;
        let denom = lchoose(M, n);
        let terms = [];
        for (let x = lo; x <= hi; x++)
            terms.push(lchoose(K, x) + lchoose(M - K, n - x) - denom);
        let mx = Math.max.apply(null, terms);
        let sum = 0;
        for (let t of terms)
            sum += Math.exp(t - mx);
        return Math.min(0, mx + Math.log(sum));
    }

    // ---- the comparison ----

    function compare(listsA, listsB, opts) {
        /* listsA, listsB: one array of normalized genes per cluster, best markers first.
         * opts: {n: top genes per cluster (default 50), universe: Set of genes in both datasets, or null:
         *        then the union of all marker genes is used (an approximation), threshold: for "no good match",
         *        score: "jaccard" or "logp"}.
         * Returns {nA, nB, M, universeApprox, inter[i][j] (count), jaccard[i][j], logp[i][j] (natural log of
         * the p-value), shared(i, j) -> gene list, score[i][j], bestA[i], bestB[j], ...} */
        opts = opts || {};
        let n = opts.n || 50;
        let universe = opts.universe || null;
        let universeApprox = !universe;
        // only the genes that could be markers in both datasets count: a gene that is not in the other
        // matrix can never be shared, and would make the hypergeometric test wrong
        let cut = function (lists) {
            return lists.map(function (genes) {
                let out = [];
                for (let g of genes) {
                    if (out.length >= n) break;
                    if (!universe || universe.has(g)) out.push(g);
                }
                return out;
            });
        };
        let A = cut(listsA), B = cut(listsB);
        if (universeApprox) {
            universe = new Set();
            for (let l of A.concat(B)) for (let g of l) universe.add(g);
        }
        let M = universe.size;
        let setsB = B.map(function (l) { return new Set(l); });
        let nA = A.length, nB = B.length;
        let inter = [], jaccard = [], logp = [];
        for (let i = 0; i < nA; i++) {
            let ri = new Int32Array(nB), rj = new Float64Array(nB), rp = new Float64Array(nB);
            for (let j = 0; j < nB; j++) {
                let k = 0;
                for (let g of A[i]) if (setsB[j].has(g)) k++;
                ri[j] = k;
                let union = A[i].length + B[j].length - k;
                rj[j] = union > 0 ? k / union : 0;
                rp[j] = (k===0) ? 0 : hyperLogTail(k, M, A[i].length, B[j].length);
            }
            inter.push(ri); jaccard.push(rj); logp.push(rp);
        }
        let res = {"nA": nA, "nB": nB, "M": M, "universeApprox": universeApprox, "listsA": A, "listsB": B,
            "inter": inter, "jaccard": jaccard, "logp": logp};
        res.shared = function (i, j) {
            return A[i].filter(function (g) { return setsB[j].has(g); });
        };
        rescore(res, opts.score || "jaccard", opts.threshold);
        return res;
    }

    function rescore(res, scoreType, threshold) {
        /* set res.score (the displayed value) and the best matches. score "logp" is -log10(p). */
        res.scoreType = scoreType;
        let LN10 = Math.log(10);
        res.score = res.jaccard.map(function (row, i) {
            if (scoreType==="logp")
                return Float64Array.from(res.logp[i], function (lp) { return -lp / LN10; });
            return Float64Array.from(row);
        });
        if (threshold===undefined || threshold===null)
            threshold = (scoreType==="logp") ? 5 : 0.1;
        res.threshold = threshold;
        let nA = res.nA, nB = res.nB;
        let bestA = [], bestB = [];
        for (let i = 0; i < nA; i++) {
            let b = -1, bs = -Infinity;
            for (let j = 0; j < nB; j++) if (res.score[i][j] > bs) { bs = res.score[i][j]; b = j; }
            bestA.push({"j": b, "score": bs});
        }
        for (let j = 0; j < nB; j++) {
            let b = -1, bs = -Infinity;
            for (let i = 0; i < nA; i++) if (res.score[i][j] > bs) { bs = res.score[i][j]; b = i; }
            bestB.push({"i": b, "score": bs});
        }
        for (let i = 0; i < nA; i++) {
            let m = bestA[i];
            m.reciprocal = (m.j!==-1 && bestB[m.j].i===i && m.score > 0);
            m.noMatch = !(m.score >= threshold);
        }
        for (let j = 0; j < nB; j++) {
            let m = bestB[j];
            m.reciprocal = (m.i!==-1 && bestA[m.i].j===j && m.score > 0);
            m.noMatch = !(m.score >= threshold);
        }
        res.bestA = bestA;
        res.bestB = bestB;
        return res;
    }

    function naturalCompare(a, b) {
        return String(a).localeCompare(String(b), undefined, {numeric: true, sensitivity: "base"});
    }

    function displayOrder(res, labelsA, labelsB) {
        /* rows: the A clusters sorted by label. Columns: each B cluster next to its best A row, so that strong
         * matches lie on the diagonal; B clusters without a good match go to the end. Greedy: a Hungarian
         * assignment could replace this later, it only has to return the same two arrays. */
        let rows = [...Array(res.nA).keys()].sort(function (a, b) { return naturalCompare(labelsA[a], labelsA[b]); });
        let rowPos = new Int32Array(res.nA);
        rows.forEach(function (r, p) { rowPos[r] = p; });
        let cols = [...Array(res.nB).keys()].sort(function (a, b) {
            let ma = res.bestB[a], mb = res.bestB[b];
            if (ma.noMatch!==mb.noMatch) return ma.noMatch ? 1 : -1;
            if (ma.noMatch) return naturalCompare(labelsB[a], labelsB[b]);
            if (ma.i!==mb.i) return rowPos[ma.i] - rowPos[mb.i];
            return mb.score - ma.score;
        });
        return {"rows": rows, "cols": cols};
    }

    return {
        normGene: normGene,
        topGenesFromRows: topGenesFromRows,
        lgamma: lgamma,
        hyperLogTail: hyperLogTail,
        compare: compare,
        rescore: rescore,
        displayOrder: displayOrder
    };
})();

if (typeof module!=="undefined" && module.exports)
    module.exports = cbCompare;
