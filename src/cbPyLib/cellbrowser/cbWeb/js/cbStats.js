// cbStats.js - statistics for the UCSC Cell Browser, pure functions, no DOM.
//
// Main entry point: propeller(), a port of speckle::propeller (Phipson et al.
// 2022, Bioinformatics 38:4720) to test for differences in cell type
// proportions between conditions, with limma's NON-robust empirical Bayes
// variance moderation (limma::squeezeVar / fitFDist / eBayes, trend=FALSE).
//
// Special functions (lgamma, digamma, trigamma, incomplete beta/gamma, t, F)
// are implemented here so the module has no dependencies.
// Loads as a plain <script> (global "cbStats") or as a Node module.

/* jshint esversion: 8 */

var cbStats = (function () {
    "use strict";

    // ---------------------------------------------------------------
    // Gamma family
    // ---------------------------------------------------------------

    var LANCZOS_G = 7;
    var LANCZOS_C = [0.99999999999980993, 676.5203681218851, -1259.1392167224028,
        771.32342877765313, -176.61502916214059, 12.507343278686905,
        -0.13857109526572012, 9.9843695780195716e-6, 1.5056327351493116e-7];
    var LOG_SQRT_2PI = 0.91893853320467274178;

    function lgamma(x) {
        /* log(|Gamma(x)|), Lanczos approximation, reflection for x < 0.5 */
        if (x < 0.5) {
            // Gamma(x) Gamma(1-x) = pi / sin(pi x)
            return Math.log(Math.PI / Math.abs(Math.sin(Math.PI * x))) - lgamma(1 - x);
        }
        x -= 1;
        var a = LANCZOS_C[0];
        var t = x + LANCZOS_G + 0.5;
        for (var i = 1; i < 9; i++)
            a += LANCZOS_C[i] / (x + i);
        return LOG_SQRT_2PI + (x + 0.5) * Math.log(t) - t + Math.log(a);
    }

    function digamma(x) {
        /* psi(x) = d/dx log Gamma(x) */
        if (isNaN(x) || x === -Infinity) return NaN;
        if (x === Infinity) return Infinity;
        if (x <= 0 && Math.floor(x) === x) return NaN;
        var r = 0;
        if (x < 0) {
            // psi(1-x) - psi(x) = pi cot(pi x)
            r = -Math.PI / Math.tan(Math.PI * x);
            x = 1 - x;
        }
        while (x < 10) { r -= 1 / x; x += 1; }
        var x2 = 1 / (x * x);
        // Bernoulli series: B2n / (2n x^2n)
        var s = x2 * (1 / 12 - x2 * (1 / 120 - x2 * (1 / 252 - x2 * (1 / 240 -
                x2 * (1 / 132 - x2 * (691 / 32760 - x2 * (1 / 12)))))));
        return r + Math.log(x) - 0.5 / x - s;
    }

    function trigamma(x) {
        /* psi'(x) */
        if (isNaN(x) || x === -Infinity) return NaN;
        if (x === Infinity) return 0;
        if (x <= 0 && Math.floor(x) === x) return NaN;
        if (x < 0) {
            // psi1(1-x) + psi1(x) = pi^2 / sin^2(pi x)
            var sn = Math.sin(Math.PI * x);
            return Math.PI * Math.PI / (sn * sn) - trigamma(1 - x);
        }
        var r = 0;
        while (x < 10) { r += 1 / (x * x); x += 1; }
        var ix = 1 / x, x2 = ix * ix;
        var s = ix + 0.5 * x2 + ix * x2 * (1 / 6 - x2 * (1 / 30 - x2 * (1 / 42 - x2 * (1 / 30 -
                x2 * (5 / 66 - x2 * (691 / 2730 - x2 * (7 / 6)))))));
        return r + s;
    }

    function tetragamma(x) {
        /* psi''(x), only for x > 0 (needed by trigammaInverse) */
        if (!(x > 0)) return NaN;
        if (x === Infinity) return 0;
        var r = 0;
        while (x < 10) { r -= 2 / (x * x * x); x += 1; }
        var ix = 1 / x, x2 = ix * ix;
        var s = -x2 - x2 * ix - x2 * x2 * (0.5 - x2 * (1 / 6 - x2 * (1 / 6 - x2 * (3 / 10 -
                x2 * (5 / 6 - x2 * (691 / 210 - x2 * (35 / 2)))))));
        return r + s;
    }

    function trigammaInverse(x) {
        /* Solve trigamma(y) = x for y > 0. Port of limma::trigammaInverse
         * (Newton iteration on 1/trigamma, Smyth 2004). */
        if (isNaN(x)) return NaN;
        if (x < 0) return NaN;
        if (x > 1e7) return 1 / Math.sqrt(x);
        if (x < 1e-6) return 1 / x;
        var y = 0.5 + 1 / x;
        for (var iter = 1; ; iter++) {
            var tri = trigamma(y);
            var dif = tri * (1 - tri / x) / tetragamma(y);
            y += dif;
            if (-dif / y < 1e-8) break;
            if (iter > 50) break;
        }
        return y;
    }

    // ---------------------------------------------------------------
    // Incomplete beta and gamma (Numerical Recipes, 2nd ed., 6.2 / 6.4)
    // ---------------------------------------------------------------

    var FPMIN = 1e-300;
    var EPS = 1e-15;
    var MAXIT = 10000;

    function betacf(a, b, x) {
        /* continued fraction for the incomplete beta function (modified Lentz) */
        var qab = a + b, qap = a + 1, qam = a - 1;
        var c = 1, d = 1 - qab * x / qap;
        if (Math.abs(d) < FPMIN) d = FPMIN;
        d = 1 / d;
        var h = d;
        for (var m = 1; m <= MAXIT; m++) {
            var m2 = 2 * m;
            var aa = m * (b - m) * x / ((qam + m2) * (a + m2));
            d = 1 + aa * d; if (Math.abs(d) < FPMIN) d = FPMIN;
            c = 1 + aa / c; if (Math.abs(c) < FPMIN) c = FPMIN;
            d = 1 / d;
            h *= d * c;
            aa = -(a + m) * (qab + m) * x / ((a + m2) * (qap + m2));
            d = 1 + aa * d; if (Math.abs(d) < FPMIN) d = FPMIN;
            c = 1 + aa / c; if (Math.abs(c) < FPMIN) c = FPMIN;
            d = 1 / d;
            var del = d * c;
            h *= del;
            if (Math.abs(del - 1) < EPS) break;
        }
        return h;
    }

    function stirlingCorr(x) {
        /* lgamma(x) - [(x-0.5) log x - x + log sqrt(2 pi)], for x >= 10 */
        var ix = 1 / x, x2 = ix * ix;
        return ix * (1 / 12 - x2 * (1 / 360 - x2 * (1 / 1260 - x2 * (1 / 1680 - x2 * (1 / 1188)))));
    }

    function lbeta(a, b) {
        /* log Beta(a, b). Avoids the cancellation of lgamma(a+b) - lgamma(b)
         * when one argument is large (t/F tests with large df). */
        var p = Math.min(a, b), q = Math.max(a, b);
        if (q < 10) return lgamma(p) + lgamma(q) - lgamma(p + q);
        // lgamma(p+q) - lgamma(q), via Stirling with correction terms
        var diff = (q - 0.5) * Math.log1p(p / q) + p * Math.log(p + q) - p +
            stirlingCorr(p + q) - stirlingCorr(q);
        return lgamma(p) - diff;
    }

    function betai(a, b, x) {
        /* regularized incomplete beta I_x(a, b) */
        if (isNaN(a) || isNaN(b) || isNaN(x)) return NaN;
        if (x <= 0) return 0;
        if (x >= 1) return 1;
        var lbt = -lbeta(a, b) + a * Math.log(x) + b * Math.log1p(-x);
        var bt = Math.exp(lbt);
        if (x < (a + 1) / (a + b + 2))
            return bt * betacf(a, b, x) / a;
        return 1 - bt * betacf(b, a, 1 - x) / b;
    }

    function betaiUpper(a, b, x) {
        /* 1 - I_x(a, b) without cancellation, = I_{1-x}(b, a) */
        return betai(b, a, 1 - x);
    }

    function gammaP(a, x) {
        /* regularized lower incomplete gamma P(a, x) */
        if (x <= 0) return 0;
        if (x === Infinity) return 1;
        if (x < a + 1) return gser(a, x);
        return 1 - gcf(a, x);
    }

    function gammaQ(a, x) {
        /* regularized upper incomplete gamma Q(a, x) = 1 - P(a, x) */
        if (x <= 0) return 1;
        if (x === Infinity) return 0;
        if (x < a + 1) return 1 - gser(a, x);
        return gcf(a, x);
    }

    function gser(a, x) {
        var ap = a, sum = 1 / a, del = sum;
        for (var n = 1; n <= MAXIT; n++) {
            ap += 1;
            del *= x / ap;
            sum += del;
            if (Math.abs(del) < Math.abs(sum) * EPS) break;
        }
        return sum * Math.exp(-x + a * Math.log(x) - lgamma(a));
    }

    function gcf(a, x) {
        var b = x + 1 - a, c = 1 / FPMIN, d = 1 / b, h = d;
        for (var i = 1; i <= MAXIT; i++) {
            var an = -i * (i - a);
            b += 2;
            d = an * d + b; if (Math.abs(d) < FPMIN) d = FPMIN;
            c = b + an / c; if (Math.abs(c) < FPMIN) c = FPMIN;
            d = 1 / d;
            var del = d * c;
            h *= del;
            if (Math.abs(del - 1) < EPS) break;
        }
        return Math.exp(-x + a * Math.log(x) - lgamma(a)) * h;
    }

    // ---------------------------------------------------------------
    // Distributions
    // ---------------------------------------------------------------

    function normCdf(z) {
        /* standard normal lower tail */
        if (isNaN(z)) return NaN;
        var q = 0.5 * gammaQ(0.5, z * z / 2); // = P(Z > |z|)
        return z < 0 ? q : 1 - q;
    }

    function tPvalueTwoSided(t, df) {
        /* P(|T| > |t|), T ~ t(df). df = Infinity -> normal. */
        if (isNaN(t) || isNaN(df) || df <= 0) return NaN;
        if (!isFinite(t)) return 0;
        if (df === Infinity) return gammaQ(0.5, t * t / 2);
        return betai(df / 2, 0.5, df / (df + t * t));
    }

    function tCdf(t, df) {
        /* P(T <= t), T ~ t(df) */
        if (isNaN(t) || isNaN(df) || df <= 0) return NaN;
        if (t === Infinity) return 1;
        if (t === -Infinity) return 0;
        var half = 0.5 * tPvalueTwoSided(t, df);
        return t < 0 ? half : 1 - half;
    }

    function chisqPvalue(x, df) {
        /* upper tail P(X > x), X ~ chi-square(df) */
        if (isNaN(x) || isNaN(df)) return NaN;
        if (x <= 0) return 1;
        return gammaQ(df / 2, x / 2);
    }

    function fPvalue(F, df1, df2) {
        /* upper tail P(X > F), X ~ F(df1, df2). df2 = Infinity -> chi-square(df1)/df1. */
        if (isNaN(F) || isNaN(df1) || isNaN(df2) || df1 <= 0 || df2 <= 0) return NaN;
        if (F <= 0) return 1;
        if (F === Infinity) return 0;
        if (df2 === Infinity) return chisqPvalue(df1 * F, df1);
        return betai(df2 / 2, df1 / 2, df2 / (df2 + df1 * F));
    }

    // ---------------------------------------------------------------
    // limma empirical Bayes (non-robust, no covariate/trend)
    // ---------------------------------------------------------------

    function median(arr) {
        var s = Array.from(arr).sort(function (a, b) { return a - b; });
        var n = s.length;
        if (n === 0) return NaN;
        var h = n >> 1;
        return (n % 2) ? s[h] : (s[h - 1] + s[h]) / 2;
    }

    function fitFDist(x, df1) {
        /* Moment estimation of the scaled F distribution of the sample
         * variances x, each with df1 degrees of freedom (scalar or array).
         * Port of limma::fitFDist with covariate=NULL.
         * Returns {scale: s0^2, df2: d0}. */
        var n = x.length;
        if (n === 0) return { scale: NaN, df2: NaN };
        if (n === 1) return { scale: x[0], df2: 0 };
        var dfArr = (typeof df1 === "number") ? null : df1;
        if (!dfArr && !(isFinite(df1) && df1 > 1e-15))
            return { scale: NaN, df2: NaN };
        var xs = [], ds = [];
        for (var i = 0; i < n; i++) {
            var d = dfArr ? dfArr[i] : df1;
            if (isFinite(d) && d > 1e-15 && isFinite(x[i]) && x[i] > -1e-15) {
                xs.push(Math.max(x[i], 0));
                ds.push(d);
            }
        }
        var nok = xs.length;
        if (nok === 0) return { scale: NaN, df2: NaN };
        if (nok === 1) return { scale: xs[0], df2: 0 };
        // zero variances: offset away from zero (limma warns here)
        var m = median(xs);
        if (m === 0) m = 1; // "More than half of residual variances are exactly zero"
        var emean = 0, e = new Array(nok), meanTri = 0;
        for (i = 0; i < nok; i++) {
            xs[i] = Math.max(xs[i], 1e-5 * m);
            e[i] = Math.log(xs[i]) - digamma(ds[i] / 2) + Math.log(ds[i] / 2);
            emean += e[i];
            meanTri += trigamma(ds[i] / 2);
        }
        emean /= nok;
        meanTri /= nok;
        var evar = 0;
        for (i = 0; i < nok; i++) evar += (e[i] - emean) * (e[i] - emean);
        evar = evar / (nok - 1) - meanTri;
        if (evar > 0) {
            var df2 = 2 * trigammaInverse(evar);
            return { scale: Math.exp(emean + digamma(df2 / 2) - Math.log(df2 / 2)), df2: df2 };
        }
        // limma: no covariate -> scale = mean of the (offset) variances
        var mx = 0;
        for (i = 0; i < nok; i++) mx += xs[i];
        return { scale: mx / nok, df2: Infinity };
    }

    function squeezeVar(s2, df) {
        /* Posterior (moderated) variances, limma::squeezeVar(robust=FALSE).
         * df: scalar or array. Returns {s2post, d0, s0sq}. */
        var n = s2.length;
        if (n === 0) throw new Error("squeezeVar: empty variance array");
        if (n === 1) return { s2post: [s2[0]], d0: 0, s0sq: s2[0] };
        var dfArr = (typeof df === "number") ? null : df;
        var v = Array.from(s2);
        if (dfArr)
            for (var i = 0; i < n; i++) if (dfArr[i] === 0) v[i] = 0;
        var fit = fitFDist(v, df);
        var d0 = fit.df2, s0sq = fit.scale;
        if (isNaN(d0)) throw new Error("squeezeVar: could not estimate prior df");
        var post = new Array(n);
        for (i = 0; i < n; i++) {
            var d = dfArr ? dfArr[i] : df;
            post[i] = (d0 === Infinity) ? s0sq : (d * v[i] + d0 * s0sq) / (d + d0);
        }
        return { s2post: post, d0: d0, s0sq: s0sq };
    }

    function bh(p) {
        /* Benjamini-Hochberg adjusted p-values, like p.adjust(p, "BH").
         * NaN/null entries are ignored (and returned as NaN). */
        var idx = [];
        for (var i = 0; i < p.length; i++)
            if (p[i] !== null && !isNaN(p[i])) idx.push(i);
        var n = idx.length;
        var out = new Array(p.length).fill(NaN);
        idx.sort(function (a, b) { return p[b] - p[a]; }); // decreasing
        var cummin = Infinity;
        for (var r = 0; r < n; r++) {
            var rank = n - r; // rank in increasing order
            var v = Math.min(1, p[idx[r]] * n / rank);
            if (v < cummin) cummin = v;
            out[idx[r]] = cummin;
        }
        return out;
    }

    // ---------------------------------------------------------------
    // Counting
    // ---------------------------------------------------------------

    function countTable(sampleArr, groupArr, sampleCount, groupCount, mask) {
        /* Cross-tabulate cells: sampleArr[i] / groupArr[i] are integer codes
         * per cell (any typed or plain array). Cells with an out-of-range code
         * (e.g. an NA code) or mask[i] == 0 are skipped.
         * Returns {data: Uint32Array(sampleCount*groupCount) row-major
         * (samples x groups), nRows, nCols, get(s,g)}. */
        var nCell = sampleArr.length;
        if (groupArr.length !== nCell) throw new Error("countTable: array lengths differ");
        if (mask && mask.length !== nCell) throw new Error("countTable: mask length differs");
        var data = new Uint32Array(sampleCount * groupCount);
        var i, s, g;
        if (mask) {
            for (i = 0; i < nCell; i++) {
                if (!mask[i]) continue;
                s = sampleArr[i]; g = groupArr[i];
                if (s < sampleCount && g < groupCount && s >= 0 && g >= 0)
                    data[s * groupCount + g]++;
            }
        } else {
            for (i = 0; i < nCell; i++) {
                s = sampleArr[i]; g = groupArr[i];
                if (s < sampleCount && g < groupCount && s >= 0 && g >= 0)
                    data[s * groupCount + g]++;
            }
        }
        return {
            data: data, nRows: sampleCount, nCols: groupCount,
            get: function (r, c) { return data[r * groupCount + c]; }
        };
    }

    function toRows(counts) {
        /* accept array-of-arrays or a countTable() result */
        if (Array.isArray(counts)) return counts;
        var rows = [];
        for (var r = 0; r < counts.nRows; r++)
            rows.push(counts.data.subarray(r * counts.nCols, (r + 1) * counts.nCols));
        return rows;
    }

    // ---------------------------------------------------------------
    // propeller
    // ---------------------------------------------------------------

    function propeller(counts, level, opts) {
        /* Test for differences in cell type proportions between the levels
         * of one factor, like speckle::propeller(robust=FALSE, trend=FALSE).
         *
         * counts: samples x groups, array of arrays or countTable() result.
         * level:  level index 0..k-1 per sample, or -1/null to drop the sample.
         * opts:   {transform: "logit"|"asin" (default "logit"),
         *          pseudocount: 0.5 (logit only),
         *          moderateZeroVar: false}
         *
         * 2 levels: moderated t of (level 0 - level 1), as speckle's
         *   contrast c(1,-1) between the first and second factor level.
         * >2 levels: moderated F over all level differences
         *   (speckle's propeller.anova).
         *
         * Returns {ok, error, mode: "ttest"|"anova", nLevels, levelSizes,
         *          d, d0, s0sq, dfTotal, moderated, transform,
         *          (dfTotal: denominator df of the test: min(d+d0, d*nGroups)
         *          for t like limma eBayes, d+d0 for F like classifyTestsF)
         *          droppedSamples: [sample index],
         *          groups: [{stat, p, padj, meanProps, ratio, df, s2, s2post}]}
         * ratio: 2 levels: meanProps[0]/meanProps[1] (speckle PropRatio);
         *        >2 levels: max(meanProps)/min(meanProps). */
        opts = opts || {};
        var transform = opts.transform || "logit";
        var pseudo = (opts.pseudocount === undefined) ? 0.5 : opts.pseudocount;
        if (transform !== "logit" && transform !== "asin")
            throw new Error("propeller: unknown transform " + transform);

        var rows = toRows(counts);
        var nGroup = rows.length ? rows[0].length : 0;

        // keep samples with a level and at least one cell
        var samp = [], lev = [], dropped = [];
        var k = 0;
        for (var s = 0; s < rows.length; s++) {
            var l = level[s];
            var tot = 0;
            for (var g = 0; g < nGroup; g++) tot += rows[s][g];
            if (l === null || l === undefined || l < 0 || tot === 0) { dropped.push(s); continue; }
            samp.push(s); lev.push(l);
            if (l + 1 > k) k = l + 1;
        }
        var n = samp.length;
        var levelSizes = new Array(k).fill(0);
        for (var i = 0; i < n; i++) levelSizes[lev[i]]++;
        var nUsedLevels = 0;
        for (var j = 0; j < k; j++) if (levelSizes[j] > 0) nUsedLevels++;

        var res = {
            ok: false, error: null, mode: null, nLevels: k, levelSizes: levelSizes,
            d: n - nUsedLevels, d0: 0, s0sq: NaN, dfTotal: NaN, moderated: false,
            transform: transform, droppedSamples: dropped, groups: []
        };
        if (nUsedLevels !== k || k < 2) {
            res.error = "need at least two levels, each with at least one sample";
            return res;
        }
        if (nGroup < 1) { res.error = "no groups"; return res; }
        var d = res.d;
        if (d < 1) {
            res.error = "no residual degrees of freedom: need more samples than levels";
            return res;
        }
        res.mode = (k === 2) ? "ttest" : "anova";

        // raw and transformed proportions, per sample (row) x group
        var raw = [], y = [];
        for (i = 0; i < n; i++) {
            var row = rows[samp[i]];
            var total = 0;
            for (g = 0; g < nGroup; g++) total += row[g];
            var totalPs = total + nGroup * pseudo;
            var rr = new Float64Array(nGroup), yy = new Float64Array(nGroup);
            for (g = 0; g < nGroup; g++) {
                var p = row[g] / total;
                rr[g] = p;
                if (transform === "logit") {
                    var pp = (row[g] + pseudo) / totalPs;
                    yy[g] = Math.log(pp / (1 - pp));
                } else {
                    yy[g] = Math.asin(Math.sqrt(p));
                }
            }
            raw.push(rr); y.push(yy);
        }

        // per group: level means, pooled within-level variance, between SS
        var means = [], meanProps = [], s2 = new Array(nGroup), ssb = new Array(nGroup);
        for (g = 0; g < nGroup; g++) {
            var m = new Float64Array(k), mp = new Float64Array(k), grand = 0;
            for (i = 0; i < n; i++) {
                m[lev[i]] += y[i][g];
                mp[lev[i]] += raw[i][g];
                grand += y[i][g];
            }
            grand /= n;
            var b = 0;
            for (j = 0; j < k; j++) {
                m[j] /= levelSizes[j];
                mp[j] /= levelSizes[j];
                b += levelSizes[j] * (m[j] - grand) * (m[j] - grand);
            }
            var rss = 0;
            for (i = 0; i < n; i++) {
                var r = y[i][g] - m[lev[i]];
                rss += r * r;
            }
            means.push(m); meanProps.push(Array.from(mp));
            s2[g] = rss / d;
            ssb[g] = b;
        }

        // variance moderation
        var anyZero = s2.some(function (v) { return v === 0; });
        var s2post = s2.slice(), d0 = 0, s0sq = NaN;
        if (nGroup >= 3 && (!anyZero || opts.moderateZeroVar)) {
            var sq = squeezeVar(s2, d);
            s2post = sq.s2post; d0 = sq.d0; s0sq = sq.s0sq;
            res.moderated = true;
        }
        // limma eBayes caps the moderated-t df at the pooled residual df
        // (d * nGroup), but classifyTestsF, which gives the F p-value, uses
        // d + d0 uncapped (Infinity -> chi-square limit).
        var dfTotal = (k === 2) ? Math.min(d + d0, d * nGroup) : d + d0;
        res.d0 = d0; res.s0sq = s0sq; res.dfTotal = dfTotal;

        var pvals = new Array(nGroup);
        for (g = 0; g < nGroup; g++) {
            var stat, pv, sp = s2post[g];
            if (k === 2) {
                var diff = means[g][0] - means[g][1];
                var se = Math.sqrt(sp * (1 / levelSizes[0] + 1 / levelSizes[1]));
                if (se === 0) { stat = diff === 0 ? 0 : diff * Infinity; pv = diff === 0 ? 1 : 0; }
                else { stat = diff / se; pv = tPvalueTwoSided(stat, dfTotal); }
            } else {
                if (sp === 0) { stat = ssb[g] === 0 ? 0 : Infinity; pv = ssb[g] === 0 ? 1 : 0; }
                else {
                    stat = ssb[g] / (k - 1) / sp;
                    pv = fPvalue(stat, k - 1, dfTotal);
                }
            }
            pvals[g] = pv;
            var mpg = meanProps[g], ratio;
            if (k === 2) ratio = mpg[0] / mpg[1];
            else ratio = Math.max.apply(null, mpg) / Math.min.apply(null, mpg);
            res.groups.push({
                stat: stat, p: pv, padj: NaN, meanProps: mpg, ratio: ratio,
                df: dfTotal, s2: s2[g], s2post: sp
            });
        }
        var padj = bh(pvals);
        for (g = 0; g < nGroup; g++) res.groups[g].padj = padj[g];
        res.ok = true;
        return res;
    }

    // ---------------------------------------------------------------
    // paired proportion test
    // ---------------------------------------------------------------

    function pairedProp(tRows, rRows) {
        /* Compare the composition of two sets of cells that come from the same samples, e.g. the cells
         * with one CRISPR target and the control cells of each mouse. tRows[i] / rRows[i]: counts per
         * group of the target / reference cells of sample i. Each sample is a pair.
         *
         * Per group, a random-effects meta-analysis over the samples (DerSimonian-Laird): each sample
         * gives d = (target proportion - reference proportion), with the binomial sampling variance
         * under "no difference", p0 (1 - p0) (1/nT + 1/nR), p0 = the proportion of both sides together.
         * The variance between samples, tau^2, is estimated from the data and added, so the
         * test does not treat the samples as identical. z = mean / se, normal p-value.
         *
         * Why not a paired t-test on the per-sample differences: a value often has 20 cells per sample.
         * In a group with 0.3% of the cells, its proportion is then 0 in almost every sample, the
         * differences are almost constant, their variance is close to zero, and t becomes huge.
         * The binomial variance keeps the uncertainty of small samples. Why raw proportions and
         * not logit or arcsin: with 20 vs. 3,000 cells, a transform is biased.
         *
         * Samples where the group has no cells on either side carry no information for that group
         * and are skipped. Returns {ok, error, n, groups: [{stat, p, meanT, meanR, diff, tau2, k}]},
         * meanT/meanR: mean proportions over the samples, diff: the weighted mean difference,
         * k: the samples used for the group. */
        var n = tRows.length;
        var nGroup = n ? tRows[0].length : 0;
        var res = { ok: false, error: null, n: n, groups: [] };
        if (n < 3) { res.error = "need at least 3 samples with cells on both sides"; return res; }
        var nT = new Float64Array(n), nR = new Float64Array(n), i, g;
        for (i = 0; i < n; i++) {
            for (g = 0; g < nGroup; g++) { nT[i] += tRows[i][g]; nR[i] += rRows[i][g]; }
            if (nT[i] === 0 || nR[i] === 0) { res.error = "a sample has no cells on one side"; return res; }
        }
        var d = new Float64Array(n), v = new Float64Array(n);
        for (g = 0; g < nGroup; g++) {
            var mt = 0, mr = 0, k = 0;
            for (i = 0; i < n; i++) {
                var a = tRows[i][g] / nT[i], b = rRows[i][g] / nR[i];
                mt += a; mr += b;
                var p0 = (tRows[i][g] + rRows[i][g]) / (nT[i] + nR[i]);
                if (p0 === 0) continue;
                d[k] = a - b;
                v[k] = p0 * (1 - p0) * (1 / nT[i] + 1 / nR[i]);
                k++;
            }
            mt /= n; mr /= n;
            var out = { stat: 0, p: 1, meanT: mt, meanR: mr, diff: 0, tau2: 0, k: k };
            res.groups.push(out);
            if (k === 0) continue;
            // fixed-effect weights, Cochran's Q, DerSimonian-Laird tau^2
            var sw = 0, sw2 = 0, swd = 0;
            for (i = 0; i < k; i++) { var w0 = 1 / v[i]; sw += w0; sw2 += w0 * w0; swd += w0 * d[i]; }
            var mu0 = swd / sw, q = 0;
            for (i = 0; i < k; i++) q += (d[i] - mu0) * (d[i] - mu0) / v[i];
            var tau2 = (k > 1) ? Math.max(0, (q - (k - 1)) / (sw - sw2 / sw)) : 0;
            var sW = 0, sWd = 0;
            for (i = 0; i < k; i++) { var w = 1 / (v[i] + tau2); sW += w; sWd += w * d[i]; }
            var mu = sWd / sW, se = Math.sqrt(1 / sW);
            out.diff = mu; out.tau2 = tau2;
            out.stat = mu / se;
            out.p = gammaQ(0.5, out.stat * out.stat / 2); // two-sided normal p, precise in the tail
        }
        res.ok = true;
        return res;
    }

    return {
        pairedProp: pairedProp,
        lgamma: lgamma,
        digamma: digamma,
        trigamma: trigamma,
        tetragamma: tetragamma,
        trigammaInverse: trigammaInverse,
        betai: betai,
        betaiUpper: betaiUpper,
        gammaP: gammaP,
        gammaQ: gammaQ,
        normCdf: normCdf,
        tCdf: tCdf,
        tPvalueTwoSided: tPvalueTwoSided,
        chisqPvalue: chisqPvalue,
        fPvalue: fPvalue,
        fitFDist: fitFDist,
        squeezeVar: squeezeVar,
        bh: bh,
        countTable: countTable,
        propeller: propeller
    };
})();

if (typeof module !== "undefined" && module.exports)
    module.exports = cbStats;
