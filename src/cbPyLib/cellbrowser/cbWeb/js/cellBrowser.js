// and expression data (string -> float, one mapping per circle)

/* jshint -W097 */
/* jshint -W117 */  // don't complain about unknown classes, like Set()
/* jshint -W104 */  // allow 'const'
/* jshint -W069 */  // object access with ["xx"]

/* TODO:
 * - status bug - reset last expression array when coloring by meta */

"use strict";

var cellbrowser = function() {
    // Debug mode: verbose console logging plus a timing bar along the bottom of
    // the window. Off by default; enabled at runtime with the URL parameter
    // ?debug=1 (inspired by the genome browser's &measureTiming). Set from the
    // URL in main() -- not here, because the URL helpers rely on regexes that are
    // initialized further down and aren't ready during module evaluation. See
    // initDebugMode() and cbTiming().
    let DEBUG = false;

    // Src: https://stackoverflow.com/questions/56393880/how-do-i-detect-dark-mode-using-javascript
    const darkModeMq = window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)');
    // 1 = light mode, 2 = dark mode; always default to light regardless of OS preference
    let lightMode = 1;

    var db = null; // the cbData object from cbData.js. Loads coords,
                   // annotations and gene expression vectors

    var gVersion = "$VERSION$"; // cellbrowser.py:copyStatic will replace this with the pip version or git release
    var gCurrentCoordName = null; // currently shown coordinates

    // Login state for the cbAnnotServer account system (see src/cbAnnotServer/).
    // null = not yet checked, false = checked and logged out,
    // {loggedIn:true, email, display_name} = logged in.
    var gCbUser = null;

    // Which sign-in providers the backend offers, from GET /api/auth/providers:
    // {password:true, providers:[{slug,label}, ...]}. null = not yet fetched.
    // The list is whatever the server's providers.conf configured, so a site
    // that adds Microsoft or CILogon gets a button here with no code change --
    // nothing in this file names an individual provider.
    var gAuthProviders = null;

    // Site config from the web root "cb.conf" file (see loadClientConf).
    // null = not yet loaded, otherwise an object of key -> value.
    var gClientConf = null;

    // object with all information needed to map to the legend colors:
    // all info about the current legend. gLegend.rows is an object with keys:
    // color, defColor, label, count, intKey, strKey
    // intKey can be int or str, depending on current coloring mode.
    // E.g. in meta coloring, it's the metadata string value.
    // When doing expression coloring, it's the expression bin index.
    // strKey is used to save manually defined colors to localStorage, a string
    var gLegend = null;

    // full sorted list of all legend values (for resetting the datalist)
    var gAllLegendValues = [];

    // Web Worker for off-thread violin plot computation
    var gViolinWorker = null;
    // incremented each time we request a new violin; used to discard stale results
    var gViolinReqId  = 0;

    // object with info about the current meta left side bar
    // keys are:
    // .rows = array of objects with .field and .value
    var gMeta = {rows : [], mode:null};

    // optional second legend, for split screen mode
    var gOtherLegend = null;

    var renderer = null;
    var mainRenderer = null; // the renderer with sliders, always the left panel in split mode

    var background = null;

    // last 10 genes
    var gRecentGenes = [];
    var gHistoryReplace = false; // true while going back/forward: changeUrl() then replaces the URL, it does not push

    // precomputed marker gene databases
    var gMarkerCellTypes = null; // [{cellType, tissue?, genes:[]}] for the currently loaded db
    var gMarkerDbUrl = null;     // URL of the last loaded marker db
    var gMarkerMd5 = null;       // md5 of downloads/markers/index.json from index.html, the cache-buster
    var gMarkerBrowseCellTypes = null; // cell types loaded in the browse popup
    var gMarkerBrowseIndexData = null; // filtered index entries for the browse popup dropdown
    var gMarkerBrowseSelectedUrl = null;  // URL last selected in the browse popup
    var gMarkerBrowseSelectedIdx = null;  // data-idx of the last selected cell type in the browse popup

    // -- CONSTANTS
    var gTitle = "UCSC Cell Browser";
    var COL_PREFIX = "col_";

    var gOpenDataset = null; // while navigating the open dataset dialog, this contains the current name
        // it's a global variable as the dialog is not a class (yet?) and it's the only piece of data
        // it is a subset of dataset.json , e.g. name, description, cell count, etc.

    var gSearchIndex = null;         // MiniSearch instance, built on first use
    var gSearchIndexLoading = false; // true while search.json is being fetched
    var gSearchIndexCallbacks = [];  // queued callbacks waiting for the index
    var gRunDatasetSearch = null;    // runSearch(query) of the open dataset dialog, so a filter change can re-run it

    // depending on the type of data, single cell or bulk RNA-seq, we call a circle a
    // "sample" or a "cell". This will adapt help menus, menus, etc.
    var gSampleDesc = "cell";
    var gFeatDesc = "gene";

    // width of left meta bar in pixels
    var metaBarWidth = 250;
    // margin between left meta bar and drawing canvas
    var metaBarMargin = 0;
    // width of legend, pixels
    var legendBarWidth = 200;
    var legendBarMargin = 0;
    // width of the metaBar tooltip (histogram)
    var metaTipWidth = 400;
    // height of pull-down menu bar at the top, in pixels
    var menuBarHeight = null; // defined at runtime by div.height
    // height of the toolbar, in pixels
    var toolBarHeight = 28;
    // position of first combobox in toolbar from left, in pixels
    var toolBarComboLeft = metaBarWidth;
    var toolBarComboTop   = 2;
    // width of the collection combobox
    var collectionComboWidth = 200;
    var layoutComboWidth = 200;
    // width of a single gene cell in the meta gene bar tables
    //var gGeneCellWidth = 66;

    // height of the trace viewer at the bottom of the screen
    var traceHeight = 100;

    // height of bottom gene bar
    var geneBarHeight = 100;
    var geneBarMargin = 5;
    // color for missing value when coloring by expression value
    //var cNullColor = "CCCCCC";
    //const cNullColor = "DDDDDD";
    //const cNullColor = "95DFFF"; //= light blue, also tried e1f6ff
    //const cNullColor = "e1f6ff"; //= light blue
    const cNullColor = "AFEFFF"; //= light blue
    //const nanColor = "DDDDDD"; // light grey

    const cDefGradPalette = "magma";  // default legend gradient palette for gene expression
    // this is a special palette, tol-sq with the first entry being a light blue, so 0 stands out a bit more
    const cDefGradPaletteHeat = "magma";  // default legend gradient palette for the heatmap
    const cDefQualPalette  = "rainbow"; // default legend palette for categorical values

    var datasetGradPalette = cDefGradPalette;
    var datasetQualPalette = cDefQualPalette;


    const exprBinCount = 10; //number of expression bins for genes
    // has to match cbData.js.exprBinCount - TODO - share the constant between these two files

    var HIDELABELSNAME = "Hide labels";
    var SHOWLABELSNAME = "Show labels";
    var METABOXTITLE   = "By Annotation";

    // maximum number of distinct values that one can color on
    const MAXCOLORCOUNT = 7000;
    const MAXLABELCOUNT = 500;

    // after this number of rows in the legend, no more color pickers are shown
    const MAXCOLPICK = 300;

    // histograms show only the top X values and summarize the rest into "other"
    var HISTOCOUNT = 12;
    // the sparkline is a bit shorter
    var SPARKHISTOCOUNT = 12;

    // if the user selects a field with more than that values, show the flipbook slider
    const gFlipbookMin = 100;

    // links to various external databases
    var dbLinks = {
        "HPO" : "https://hpo.jax.org/browse/gene/NCBIGene:", // entrez ID
        "OMIM" : "https://omim.org/entry/", // OMIM ID
        "COSMIC" : "http://cancer.sanger.ac.uk/cosmic/gene/analysis?ln=", // gene symbol
        "SFARI" : "https://gene.sfari.org/database/human-gene/", // gene symbol
        "GeneCards" : "https://www.genecards.org/cgi-bin/carddisp.pl?gene=", // gene symbol
        "MGI" : "https://www.informatics.jax.org/marker/summary?nomen=", // mouse gene symbol
        "MGIGene" : "https://www.informatics.jax.org/marker/MGI:", // numeric MGI ID
        "AllenMouseISH" : "https://mouse.brain-map.org/search/show?exact_match=true&search_type=gene&search_term=", // mouse gene symbol
        "IMPC" : "https://www.mousephenotype.org/data/search?term=", // mouse gene symbol
        "IMPCGene" : "https://www.mousephenotype.org/data/genes/MGI:", // numeric MGI ID
        "ZFIN" : "https://zfin.org/", // ZFIN ID
        "BrainSpLMD" : "http://www.brainspan.org/lcm/search?exact_match=true&search_type=gene&search_term=", // entrez
        "BrainSpMouseDev" : "http://developingmouse.brain-map.org/gene/show/", // internal Brainspan ID
        "LMD" : "http://www.brainspan.org/lcm/search?exact_match=true&search_type=gene&search_term=" // entrez
    };

    // Databases we used to link to that have gone away. Marker files annotated before the link
    // was dropped still carry these tokens, so they are skipped when a marker table is drawn
    // rather than rendered as a bare word. Eurexpress: eurexpress.org no longer serves a valid
    // certificate, and its assay IDs mean nothing at any other site, so there is no replacement.
    var deadDbs = {"Eurexp" : true};

    // Mouse gene symbol -> numeric MGI ID. With it, MGI and IMPC links go to the gene page;
    // without it they go to a symbol search, which is where they went before this table
    // existed. Built by cbWeb/genes/makeMgiIds.py out of the MGI file we already ship for
    // ortholog mapping, and named after the version of that file so it can be cached forever.
    var mgiIdsFile = "mgiIds-8Dec17.json";
    var gMgiIds = null;        // the table, once it has arrived
    var gMgiIdsLoading = null; // the promise for it while it is in flight

    function loadMgiIds() {
    /* fetch the symbol -> MGI ID table once, and hand back a promise for it. A failure
     * resolves to an empty table rather than rejecting: every link has a symbol-search
     * fallback, so a table that never arrives costs precision, not a working page. */
        if (gMgiIds !== null)
            return Promise.resolve(gMgiIds);
        if (gMgiIdsLoading !== null)
            return gMgiIdsLoading;

        var url = cbUtil.dataUrl(["genes", mgiIdsFile]);
        gMgiIdsLoading = new Promise(function(resolve) {
            // silent: a missing table is a fallback, not something to alert the user about
            cbUtil.loadJson(url, function(data) {
                gMgiIds = data || {};
                gMgiIdsLoading = null;
                resolve(gMgiIds);
            }, true);
        });
        return gMgiIdsLoading;
    }

    function extLink(url, label, title) {
    /* one link in the Links column of a marker table */
        return "<a target=_blank class='link' style='font-size:80%; color:#AAA' title='"+title+"' href='"+url+"'>"+label+"</a>";
    }

    function mgiLinkUrls(sym) {
    /* MGI and IMPC URLs for a mouse gene symbol: the gene page when the symbol is in the
     * ID table, the symbol search when it is not. */
        var mgiId = gMgiIds ? gMgiIds[sym] : undefined;
        if (mgiId === undefined)
            return {
                mgi : dbLinks.MGI+encodeURIComponent(sym),
                impc : dbLinks.IMPC+encodeURIComponent(sym)
            };
        return {
            mgi : dbLinks.MGIGene+mgiId,
            impc : dbLinks.IMPCGene+mgiId
        };
    }

    function _dump(o) {
    /* for debugging */
        if(DEBUG) console.log(JSON.stringify(o));
    }

    function formatString (str) {
        /* Stackoverflow code https://stackoverflow.com/a/18234317/233871 */
        /* "a{0}bcd{1}ef".formatUnicorn("foo", "bar"); // yields "aFOObcdBARef" */
            if (arguments.length) {
                var t = typeof arguments[0];
                var key;
                var args = ("string" === t || "number" === t) ?
                    Array.prototype.slice.call(arguments)
                    : arguments[0];

                for (key in args) {
                    str = str.replace(new RegExp("\\{" + key + "\\}", "gi"), args[key]);
                }
            }
            return str;
        }

    // Median of medians: https://en.wikipedia.org/wiki/Median_of_medians
    // find median in an unsorted array, worst-case complexity O(n).
    // from https://gist.github.com/wlchn/ee15de1da59b8d6981a400eee4376ea4
    const selectMedian = (arr, compare) => {
        return _selectK(arr, Math.floor(arr.length / 2), compare);
    };

    const _selectK = (arr, k, compare) => {
        if (!Array.isArray(arr) || arr.length === 0 || arr.length - 1 < k) {
            return;
        }
        if (arr.length === 1) {
            return arr[0];
        }
        let idx = _selectIdx(arr, 0, arr.length - 1, k, compare || _defaultCompare);
        return arr[idx];
    };

    const _partition = (arr, left, right, pivot, compare) => {
        let temp = arr[pivot];
        arr[pivot] = arr[right];
        arr[right] = temp;
        let track = left;
        for (let i = left; i < right; i++) {
            // if (arr[i] < arr[right]) {
            if (compare(arr[i], arr[right]) === -1) {
                let t = arr[i];
                arr[i] = arr[track];
                arr[track] = t;
                track++;
            }
        }
        temp = arr[track];
        arr[track] = arr[right];
        arr[right] = temp;
        return track;
    };

    const _selectIdx = (arr, left, right, k, compare) => {
        if (left === right) {
            return left;
        }
        let dest = left + k;
        while (true) {
            let pivotIndex =
                right - left + 1 <= 5
                ? Math.floor(Math.random() * (right - left + 1)) + left
                : _medianOfMedians(arr, left, right, compare);
            pivotIndex = _partition(arr, left, right, pivotIndex, compare);
            if (pivotIndex === dest) {
                return pivotIndex;
            } else if (pivotIndex < dest) {
                left = pivotIndex + 1;
            } else {
                right = pivotIndex - 1;
            }
        }
    };

    const _medianOfMedians = (arr, left, right, compare) => {
        let numMedians = Math.ceil((right - left) / 5);
        for (let i = 0; i < numMedians; i++) {
        let subLeft = left + i * 5;
        let subRight = subLeft + 4;
        if (subRight > right) {
            subRight = right;
        }
        let medianIdx = _selectIdx(arr, subLeft, subRight, Math.floor((subRight - subLeft) / 2), compare);
        let temp = arr[medianIdx];
        arr[medianIdx] = arr[left + i];
        arr[left + i] = temp;
        }
        return _selectIdx(arr, left, left + numMedians - 1, Math.floor(numMedians / 2), compare);
    };

    const _defaultCompare = (a, b) => {
        return a < b ? -1 : a > b ? 1 : 0;
    };
    // End median of medians

    function debug(msg, args) {
        if (DEBUG) {
            console.log(formatString(msg, args));
        }
    }

    // --- Debug timing (like the genome browser's measureTiming) ---------------
    // A running timer over the main dataset-load phases. Each cbTiming(label)
    // call records the milliseconds since the previous call and appends a segment
    // to the on-screen debug bar (and the console). Reset per dataset load. All
    // calls are no-ops unless debug mode is on (?debug=1), so the marks sprinkled
    // through the load path cost nothing in normal use.
    //
    // The bar can hold more than one timing run, separated by cbTimingGroup().
    // The load phases are the first run; a differential expression job, which the
    // user may start minutes later, is a second one, so its numbers are measured
    // from the click and not from page load.
    //
    // rows entries are {label, delta, total} for a mark, or {group:name} for the
    // start of a run.
    var gDebugTiming = { t0: null, last: null, rows: [], lastDraw: null };

    function initDebugMode() {
        /* turn on debug mode if the URL has ?debug=1 (or ?debug=on). Call once at
           startup, after the URL helpers' regexes are initialized. */
        var debugVar = getVar("debug");
        DEBUG = (debugVar==="1" || debugVar==="on");
        // maxPlot.js and maxHeat.js are separate modules and cannot see the DEBUG
        // above, which is private to this one. They read window.doDebug instead --
        // maxPlot's debug() already did, it was just never set anywhere.
        window.doDebug = DEBUG;
        if (DEBUG)
            console.log("cellBrowser: debug mode on (?debug=1)");
    }

    function cbTimingReset() {
        /* start a fresh timing run (called at the top of loadDataset) */
        gDebugTiming = { t0: null, last: null, rows: [], lastDraw: null };
    }

    function cbTimingGroup(name) {
        /* start a new timing run on the same bar, keeping the runs already there.
           Deltas and the total of the marks that follow are counted from here. A
           second run under the same name replaces the first, so repeatedly running
           the same thing does not make the bar grow without end. */
        if (!DEBUG) return;
        for (var i=0; i<gDebugTiming.rows.length; i++)
            if (gDebugTiming.rows[i].group===name) { gDebugTiming.rows.length = i; break; }
        var now = performance.now();
        gDebugTiming.rows.push({group:name});
        gDebugTiming.t0 = now;
        gDebugTiming.last = now;
        updateDebugBar();
    }

    function wrapDrawTiming(rend) {
        /* wrap a MaxPlot's drawDots so each WebGL draw logs its duration and
           updates the live 'draw' segment of the debug bar. Only called when
           debug mode is on, so normal use keeps the original method untouched. */
        if (!rend || rend._drawTimingWrapped) return;
        rend._drawTimingWrapped = true;
        var orig = rend.drawDots;
        rend.drawDots = function() {
            var t = performance.now();
            var ret = orig.apply(rend, arguments);
            var ms = performance.now() - t;
            gDebugTiming.lastDraw = ms;
            console.log("cbTiming drawDots: "+ms.toFixed(1)+" ms");
            updateDebugBar();
            return ret;
        };
    }

    function cbTiming(label) {
        /* record ms elapsed since the last cbTiming() call under 'label' */
        if (!DEBUG) return;
        var now = performance.now();
        if (gDebugTiming.t0===null) { gDebugTiming.t0 = now; gDebugTiming.last = now; }
        var delta = now - gDebugTiming.last;
        var total = now - gDebugTiming.t0;
        gDebugTiming.rows.push({label:label, delta:delta, total:total});
        console.log("cbTiming "+label+": +"+delta.toFixed(0)+" ms (total "+total.toFixed(0)+" ms)");
        gDebugTiming.last = now;
        updateDebugBar();
    }

    function updateDebugBar() {
        /* draw/refresh the fixed timing bar along the bottom of the window. Each
           timing run gets its own row and the bar grows upward, so the load
           numbers keep the position they had before a DE run was added, and the
           close box stays put instead of being buried under a long line. */
        if (!DEBUG) return;
        var el = document.getElementById("tpDebugBar");
        if (!el) {
            el = document.createElement("div");
            el.id = "tpDebugBar";
            document.body.appendChild(el);
        }
        var rows = [];      // one finished row of html per timing run
        var segs = null;    // segments of the row being built
        var total = 0;

        function endRow(extra) {
            if (segs===null) return;
            segs.push("<span class='tpDebugSeg tpDebugTot'>total "+total.toFixed(0)+" ms</span>");
            if (extra) segs.push(extra);
            rows.push("<div class='tpDebugRow'>"+segs.join("")+"</div>");
        }
        function startRow(label, cls) {
            endRow();
            segs = ["<span class='tpDebugSeg "+cls+"'>"+label+"</span>"];
            total = 0;
        }

        startRow("debug", "tpDebugTag");        // the dataset-load run leads the bar
        for (var i=0; i<gDebugTiming.rows.length; i++) {
            var r = gDebugTiming.rows[i];
            if (r.group!==undefined) {          // a new run: give it a row of its own
                startRow(r.group, "tpDebugGroup");
                continue;
            }
            total = r.total;
            segs.push("<span class='tpDebugSeg'><span class='tpDebugLbl'>"+r.label+
                "</span> <span class='tpDebugVal'>+"+r.delta.toFixed(0)+" ms</span></span>");
        }
        // the last redraw is whatever the renderer did most recently, so it belongs
        // to the run at the bottom -- after a DE recolor, that is the DE row
        var drawSeg = (gDebugTiming.lastDraw===null) ? null :
            "<span class='tpDebugSeg tpDebugDraw'>draw "+gDebugTiming.lastDraw.toFixed(1)+" ms</span>";
        endRow(drawSeg);

        el.innerHTML = rows.join("") +
            "<span class='tpDebugClose' title='hide (reload without debug=1 to disable)'>&times;</span>";
        el.style.display = "block";
        el.querySelector(".tpDebugClose").onclick = function() { el.style.display = "none"; };
    }

    const getRandomIndexes = (length, size) =>
    /* get 'size' random indexes from an array of length 'length' */
    {
        const indexes = [];
        const created = {};
      
        while (indexes.length < size) {
          const random = Math.floor(Math.random() * length);
          if (!created[random]) {
            indexes.push(random);
            created[random] = true;
          }
        }
        return indexes;
    };

    function arrSample(arr, size) {
        var arrLen = arr.length; 
        let rndIndexes = getRandomIndexes(arrLen, size);
        let sampleArr = [];
        for (let i = 0; i < rndIndexes.length; i++) {
            let rndIdx = rndIndexes[i];
            sampleArr.push(arr[rndIdx]);
        }
        return sampleArr;
    }

    function warn(msg) {
        alert(msg);
    }

    function getById(query) {
        return document.getElementById(query);
    }

    function cloneObj(d) {
    /* returns a copy of an object, wasteful */
        // see http://stackoverflow.com/questions/122102/what-is-the-most-efficient-way-to-deep-clone-an-object-in-javascript
        return JSON.parse(JSON.stringify(d));
    }

    function cloneArray(a) {
    /* returns a copy of an array */
        return a.slice();
    }

    function copyNonNull(srcArr, trgArr) {
    /* copy non-null values to trgArr */
        if (srcArr.length!==trgArr.length)
            alert("warning - copyNonNull - target and source array have different sizes.");

        for (var i = 0; i < srcArr.length; i++) {
            if (srcArr[i]!==null)
                trgArr[i] = srcArr[i];
        }
        return trgArr;
    }

    function isEmpty(obj) {
        for(var key in obj) {
            if(obj.hasOwnProperty(key))
                return false;
        }
        return true;
    }

    function allEmpty(arr) {
        /* return true if all members of array are white space only strings */
        var newArr = arr.filter(function(str) { return /\S/.test(str); });
        return (newArr.length===0);
    }

    function copyNonEmpty(srcArr, trgArr) {
    /* copy from src to target array if value is not "". Just return trgArr is srcArr is null or lengths don't match.  */
        if (!srcArr || (srcArr.length!==trgArr.length))
            return trgArr;

        for (var i = 0; i < srcArr.length; i++) {
            if (srcArr[i]!=="")
                trgArr[i] = srcArr[i];
        }
        return trgArr;
    }

    function keys(o) {
    /* return all keys of object as an array */
        var allKeys = [];
        for(var k in o) allKeys.push(k);
        return allKeys;
    }

    function trackEvent(eventName, eventLabel) {
    /* send an event to google analytics */
        if (typeof gtag !== 'function')
            return;
        gtag('event', eventName, {"name": eventLabel, "value":1.0});
        gtag('event', eventName, {"dataset_name": eventLabel});
    }

    function reportWebglProblem(eventName, reason) {
        /* count a WebGL problem in two ways: a Google Analytics event, and a request for a file
         * that does not exist, which shows up in the Apache access log (with the user agent) even
         * when an ad blocker stops Google Analytics. Silent: it must never bother the user.
         * eventName: "webgl_unavailable" (plot uses canvas 2D, reason says why), or from maxPlot:
         * "webgl_context_lost", "webgl_context_restored", "webgl_restore_timeout", "webgl_restore_failed" */
        if (!reason)
            reason = eventName;
        let dsName = (db && db.name) ? db.name : "";
        if (typeof gtag === 'function')
            gtag('event', eventName, {"reason": reason, "dataset_name": dsName});
        try {
            fetch("noWebgl.html?reason="+encodeURIComponent(reason), {cache: "no-store"}).catch(function() {});
        } catch (err) {
            // old browser without fetch, ignore
        }
    }

    function trackEventObj(eventName, obj) {
    /* send an event with parameters obj to google analytics */
        if (typeof gtag !== 'function')
            return;
        gtag('event', eventName, obj);
    }

    function classAddListener(className, type, listener) {
        /* add an event listener for all elements of a class */
        var els = document.getElementsByClassName(className);
        for (let el of els) {
            el.addEventListener(type, listener);
        }
    }

    function capitalize(s) {
        return s[0].toUpperCase() + s.slice(1);
    }

    function cleanString(s) {
        /* make sure that string only contains normal characters. Good when printing something that may contain
         * dangerous ones */
        if (s===undefined)
            return undefined;
        return s.replace(/[^0-9a-zA-Z _-]/g, '');
    }

    function cleanStrings(inArr) {
        /* cleanString on arrays */
        var outArr = [];
        for (var i = 0; i < inArr.length; i++) {
            var s = inArr[i];
            outArr.push(cleanString(s));
        }
        return outArr;
    }

    function htmlEscape(s) {
        /* s as text that is safe inside HTML, including a quoted attribute
         * value (single or double quotes). Use it for anything that did not come
         * from this file: labels, gene names, values from datasets or users. */
        return String(s==null ? "" : s).replace(/[&<>"']/g, function(c) {
            return {"&":"&amp;", "<":"&lt;", ">":"&gt;", "\"":"&quot;", "'":"&#39;"}[c]; });
    }

    function sheetText(s) {
        /* s as one text cell of a downloaded TSV or CSV file: tabs and line
         * breaks become spaces so it can't split into more cells or rows, and a
         * leading = + - @ gets a ' in front, so a spreadsheet shows it as text
         * instead of running it as a formula. Only for text columns: a negative
         * number would get the ' too. */
        s = String(s==null ? "" : s).replace(/[\t\r\n]+/g, " ");
        return /^[=+\-@]/.test(s) ? "'" + s : s;
    }

    function slugify(str) {
        /* "Human Breast Cell Atlas" -> "human-breast-cell-atlas", for URLs */
        return String(str).toLowerCase().replace(/[^a-z0-9]+/g, "-")
                          .replace(/^-+|-+$/g, "");
    }

    function resolveFilterVals(selPar, filterVals) {
        /* Turn a facet URL parameter into real facet values.
         * Accepts, in order of preference:
         *   ?proj=human-breast-cell-atlas     slug of the value (canonical)
         *   ?proj=slug-one,slug-two           comma-separated for multi-select
         *   ?proj=Human Breast Cell Atlas     the literal value
         *   ?proj=SFARI GTEx                  legacy space-separated values
         * Space used to be the multi-select separator, which silently broke any
         * value containing a space -- "Human Breast Cell Atlas" was parsed as
         * four filters and over-matched. Resolving against the known values
         * first means multi-word values now work. */
        // filterVals comes from getDatasetAttrs(), which returns [value, label]
        // pairs like ["Human Cell Atlas", "Human Cell Atlas (28)"] -- plain
        // strings are also accepted. Key off the value, as buildComboBox does,
        // otherwise the whole pair gets slugified and nothing ever matches.
        var bySlug = {};
        for (var i = 0; i < filterVals.length; i++) {
            var fv = filterVals[i];
            var val = Array.isArray(fv) ? fv[0] : fv;
            bySlug[slugify(val)] = val;
        }

        var toks = (selPar.indexOf(",") !== -1) ? selPar.split(",") : [selPar];
        var out = [];
        for (var t = 0; t < toks.length; t++) {
            var tok = toks[t].trim();
            if (tok === "")
                continue;
            var hit = bySlug[slugify(tok)];
            if (hit !== undefined) {
                out.push(hit);
                continue;
            }
            // legacy space-separated list: resolve each word on its own
            if (tok.indexOf(" ") !== -1) {
                var parts = tok.split(" "), anyHit = false;
                for (var p = 0; p < parts.length; p++) {
                    var h2 = bySlug[slugify(parts[p])];
                    if (h2 !== undefined) { out.push(h2); anyHit = true; }
                }
                if (anyHit)
                    continue;
            }
            out.push(tok); // unknown value, pass through
        }
        return out;
    }

    function findMetaValIndex(metaInfo, value) {
        /* return the index of the value of an enum meta field */
        var valCounts = metaInfo.valCounts;
        for (var valIdx = 0; valIdx < valCounts.length; valIdx++) {
            if (valCounts[valIdx][0]===value)
                return valIdx;
        }
    }

    function intersectArrays(arrList) {
        /* return the intersection of all arrays as an array. Non-IE11? */
        var smallSet = new Set(arrList[0]);
        for (var i=1; i < arrList.length; i++) {
            var otherSet = new Set(arrList[i]);
            smallSet = new Set([...smallSet].filter(x => otherSet.has(x)));
        }
        var newArr = Array.from(smallSet);
        // alternative without spread:
        //function intersection(setA, setB) {
          //  var _intersection = new Set();
          //  for (var elem of setB) {
          //      if (setA.has(elem)) {
          //          _intersection.add(elem);
          //      }
          //  }
          //  return _intersection;
        //}
        return newArr;
    }

    function saveToUrl(key, value, defaultValue) {
    /* save a value in both localStorage and the URL. If the value is defaultValue or null, remove it */
        if (value===defaultValue || value===null) {
            localStorage.removeItem(key);
            delState(key);
        }
        else {
            localStorage.setItem(key, value);
            addStateVar(key, value);
        }
    }

    function getFromUrl(key, defaultValue) {
    /* get a value from localStorage or the current URL or return the default if not defined in either place.
     * The URL overrides localStorage. */
        var val = getVar(key);
        if (val!==undefined)
            return val;

        val = localStorage.getItem(key);
        if (val===null)
            return defaultValue
        else
            return val;
    }

    function getBaseUrl() {
       /* return URL of current page, without args or query part */
       var myUrl = window.location.href;
       myUrl = myUrl.replace("#", "");
       var urlParts = myUrl.split("?");
       var baseUrl = urlParts[0];
       return baseUrl;
    }

    function copyToClipboard(element) {
    /* https://stackoverflow.com/questions/22581345/click-button-copy-to-clipboard-using-jquery */
        var $temp = $("<input>");
        $("body").append($temp);
        $temp.val($(element).text()).select();
        document.execCommand("copy");
        $temp.remove();
    }

    function iWantHue(n) {
        /* a palette as downloaded from iwanthue.com - not sure if this is better. Ellen likes it */
        if (n>30)
            return null;

        var colList = ["7e4401", "244acd", "afc300", "a144cb", "00a13e",
            "f064e5", "478700", "727eff", "9ed671", "b6006c", "5fdd90", "f8384b",
            "00b199", "bb000f", "0052a3", "fcba56", "005989", "c57000", "7a3a78",
            "ccca76", "ff6591", "265e1c", "ff726c", "7b8550", "923223", "9a7e00",
            "ffa9ad", "5f5300", "ff9d76", "b3885f"];
        var colList2 = ["cd6a00", "843dc3", "c9cd31", "eda3ff", "854350"];
        if (n<=5)
            colList = colList2;
        return colList.slice(0, n);
    }

    function activateTooltip(selector) {
        // see noconflict line in html source code, I had to rename BS's tooltip to avoid overwrite by jquery, argh: both are called .tooltip() !
        var ttOpt = {
            "html": true,
            "animation": false,
            "delay": {"show":350, "hide":100},
            "trigger" : "hover",
            container:"body"
        };
        $(selector).bsTooltip(ttOpt);
    }

    function menuBarHide(idStr) {
    /* hide a menu bar selector */
         $(idStr).parent().addClass("disabled").css("pointer-events", "none");
    }

    function menuBarShow(idStr) {
    /* show a menu bar entry given its selector */
         $(idStr).parent().removeClass("disabled").css("pointer-events", '');
    }

    function updateMenu() {
    /* deactivate menu options based on current variables */
     // the "hide selected" etc menu options are only shown if some cells are selected
     if (renderer.selCells.length===0) {
         menuBarHide("#tpOnlySelectedButton");
         menuBarHide("#tpFilterButton");
     }
     else {
         menuBarShow("#tpOnlySelectedButton");
         menuBarShow("#tpFilterButton");
     }

     // the "show all" menu entry is only shown if some dots are actually hidden
     //if ((pixelCoords!==null && shownCoords!==null) && pixelCoords.length===shownCoords.length)
         //menuBarHide("#tpShowAllButton");
     //else
         //menuBarShow("#tpShowAllButton");

     //$("#tpTrans"+(transparency*100)).addClass("active");
     //$("#tpSize"+circleSize).addClass("active");

     // the "hide labels" menu entry is only shown if there are labels
     //if (gCurrentDataset.labelField === null)
         //menuBarHide("#tpHideLabels");
     //if (gCurrentDataset.showLabels===true)
         //$("#tpHideLabels").text(HIDELABELSNAME);
     //else
         //$("#tpHideLabels").text(SHOWLABELSNAME);
    }

    function prettySeqDist(count, addSign) {
        /* create human-readable string from chrom distance */
        var f = count;
        if (f==="0")
            return "+0bp";

        var sign = "";
        if (addSign && count > 0)
            sign = "+";

        if (Math.abs(count)>=1000000) {
            f = (count / 1000000);
            return sign+f.toFixed(3)+"Mbp";
        }
        if (Math.abs(count)>=10000) {
            f = (count / 1000);
            return sign+f.toFixed(2)+"kbp";
        }
        if (Math.abs(count)>=1000) {
            f = (count / 1000);
            return sign+f.toFixed(2)+"kbp";
        }
        return sign+f+"bp";
    }

    function prettyNumber(count, isBp) /*str*/ {
        /* convert a number to a shorter string, e.g. 1200 -> 1.2k, 1200000 -> 1.2M, etc */
        var f = count;
        if (count>1000000) {
            f = (count / 1000000);
            return f.toFixed(1)+"M";
        }
        if (count>10000) {
            f = (count / 1000);
            return f.toFixed(0)+"k";
        }
        if (count>1000) {
            f = (count / 1000);
            return f.toFixed(1)+"k";
        }
        return f;
    }

    function addMd5(url, md5s, key) {
        /* lookup key in md5s and add value to url separate by ? */
        if (md5s && md5s[key])
            url += "?"+md5s[key];
        return url;
    }

    function preloadImage(url) {
        let img= new Image();
        img.src = url;
    }

    function openDatasetLoadPane(datasetInfo, openTab) {
        /* open dataset dialog: load html into the three panes  */
        //var datasetName = datasetInfo.name;
        //var md5 = datasetInfo.md5;
        // the UCSC apache serves latin1, so we force it back to utf8
        gOpenDataset = datasetInfo; // for click handlers in the right panel

        $.ajaxSetup({
            'beforeSend' : function(xhr) {
                if (xhr && xhr.overrideMimeType)
                    xhr.overrideMimeType('text/html; charset=utf8');
            },
        });

        let datasetName = datasetInfo.name;
        let md5 = datasetInfo.md5;
        if (datasetInfo.hasFiles && datasetInfo.hasFiles.indexOf("datasetDesc")!==-1) {
            // description is not through html files but a json file
            var jsonUrl = cbUtil.dataUrl([datasetName, "desc.json"]) +"?"+md5;
            fetch(jsonUrl)
              .then(function(response) {
                if(!response.ok) {
                    throw new Error('Could not find desc.json file');
                }
                return response.json();
              })
              .catch(function(err) {
                  var msg = "File "+jsonUrl+" was not found but datasetDesc.json has 'datasetDesc' in hasFiles. Internal error. Please contact the site admin or cells@ucsc.edu";
                  $( "#pane1" ).html(msg);
                  $( "#pane2" ).html(msg);
                  $( "#pane3" ).html(msg);
                  $( "#pane3" ).show();
              })
              .then(function(desc) {
                  datasetDescToHtml(datasetInfo, desc);
                  if (openTab==="images")
                      $("#tabLinkImg").click();
              });
        }
        else {
          var message = "This dataset does not seem to have a desc.conf file. Please "+
              "read https://cellbrowser.readthedocs.io/en/master/dataDesc.html or run 'cbBuild --init' to create one";
          if (datasetInfo.abstract)
              // the top-level non-hierarchy dataset.conf has a message in it. Use it here, as a fallback.
              message = datasetInfo.abstract;

          $( "#pane1" ).html(message);
          $( "#pane2" ).hide();
          $( "#tabLink2" ).hide();
          $( "#pane3" ).hide();
          $( "#tabLink3" ).hide();
        }
        var tabIdx = 0;
        if (openTab==="images")
            tabIdx=3;
        $("#tpOpenDialogTabs").tabs("refresh").tabs("option", "active", tabIdx);
        if (openTab==="images")
            $("#tabLinkImg").click();
    }

    let descLabels = {
        "paper_url":"Publication",
        "other_url" : "Website",
        "hubUrl" : "UCSC Genome Browser",
        "geo_series" : "NCBI GEO Series", // = CIRM tagsV5
        "sra" : "NCBI Short Read Archive",
        "pmid" : "PubMed Abstract",
        "pmcid" : "PubMed Fulltext",
        "sra_study" : "NCBI Short-Read Archive",
        "ega_study" : "European Genotype-Phenot. Archive Study",
        "ega_dataset" : "European Genotype-Phenot. Archive Dataset",
        "bioproject" : "NCBI Bioproject",
        "dbgap" : "NCBI DbGaP",
        "biorxiv_url" : "BioRxiv preprint",
        "doi" : "Publication Fulltext",
        "cbDoi" : "Data Citation DOI",
        "cap_project" : "Cell Annotation Platform",
        "arrayexpress" : "ArrayExpress",
        "ena_project" : "European Nucleotide Archive",
        "hca_dcp" : "Human Cell Atlas Data Portal",
        "cirm_dataset" : "California Institute of Regenerative Medicine Dataset",
        "zenodo" : "Zenodo",
        "psypheno" : "SSPsyGene",
    };

    let descUrls = {
        "geo_series" : "https://www.ncbi.nlm.nih.gov/geo/query/acc.cgi?acc=",
        "sra_study" : "https://trace.ncbi.nlm.nih.gov/Traces/sra/?study=",
        "bioproject" : "https://www.ncbi.nlm.nih.gov/bioproject/",
        "ega_study" : "https://ega-archive.org/studies/",
        "ega_dataset" : "https://ega-archive.org/datasets/",
        "pmid" : "https://www.ncbi.nlm.nih.gov/pubmed/",
        "pmcid" : "https://www.ncbi.nlm.nih.gov/pmc/articles/",
        "dbgap" : "https://www.ncbi.nlm.nih.gov/projects/gap/cgi-bin/study.cgi?study_id=",
        "doi" : "http://dx.doi.org/",
        "cbDoi" : "http://dx.doi.org/",
        "cap_project" : "https://celltype.info/project/",
        "ena_project" : "https://www.ebi.ac.uk/ena/data/view/",
        "cirm_dataset" : "https://cirm.ucsc.edu/d/",
        "arrayexpress" : "https://www.ebi.ac.uk/arrayexpress/experiments/",
        "hca_dcp" : "https://data.humancellatlas.org/explore/projects/",
        "zenodo" : "https://doi.org/",
        "psypheno" : "https://psypheno.gi.ucsc.edu/full-datasets?select=",
    }

    function htmlAddLink(htmls, desc, key, linkLabel) {
        /* add a link to html on a new line. if desc[key] includes a space, the part after it is the link label. */
        if (!desc[key])
            return;

        let label = "Link";
        if (linkLabel)
            label = linkLabel;
        else
            label = descLabels[key];

        htmls.push("<b>");
        htmls.push(label);
        htmls.push(": </b>");

        // for cases where more than one ID is needed, this function also accepts a list in the object
        // for 99% of the cases, it'll be a string though
        let urls = desc[key];
        if (!(urls instanceof Array))
            urls = [urls];

        let frags = []; // html fragments, one per identifier
        for (let url of urls) {
            url = url.toString(); // in case it's an integer or float
            let urlLabel = url;
            let spcPos = url.indexOf(" ");
            if (spcPos!==-1) {
                urlLabel = url.slice(spcPos+1);
                url = url.slice(0,spcPos);
            }

            if (!url.startsWith("http"))
                url = descUrls[key]+url;

            let parts = []
            parts.push("<a target=_blank href='");
            parts.push(url);
            parts.push("'>");
            parts.push(urlLabel);
            parts.push("</a>");
            let htmlLine = parts.join("");
            frags.push(htmlLine);
        }
        htmls.push(frags.join(", "));
        htmls.push("<br>");
    }

    function buildLinkToMatrix(htmls, dsName, matFname, label) {
        /* link to a matrix file for download, handles mtx.gz */
        if (label)
            htmls.push("<b> Matrix for "+label+":</b> ");

        htmls.push("<a href='"+cbUtil.dataUrl([dsName, matFname])+"'>"+matFname+"</a>");
        if (matFname.endsWith(".mtx.gz")) {
            var prefix = "";
            if (matFname.indexOf("_")!==-1)
                prefix = matFname.split("_")[0]+"_";
            var ftName = prefix+"features.tsv.gz";
            htmls.push(", <a href='"+cbUtil.dataUrl([dsName, ftName])+"'>"+ftName+"</a>");
            var barName = prefix+"barcodes.tsv.gz";
            htmls.push(", <a href='"+cbUtil.dataUrl([dsName, barName])+"'>"+barName+"</a>");
        }
        htmls.push("<br>");
    }

    function buildSupplFiles(desc, dsName, htmls) {
        /* create html with links to supplementary files */
        if (desc.supplFiles) {
            let supplFiles = desc.supplFiles;
            for (let suppFile of supplFiles) {
                let label = suppFile.label;
                let fname = suppFile.file;
                htmls.push("<b>"+label+":</b> <a href='"+cbUtil.dataUrl([dsName, fname]));
                htmls.push("'>"+fname+"</a>");
                htmls.push("<br>");
            }
        }
    }

    function buildDownloadsPane(datasetInfo, desc) {
        var htmls = [];
        if (datasetInfo.name==="") { // the top-level desc page has no methods/downloads, it has only informative text
            $( "#pane3" ).hide();
            $( "#tabLink3" ).hide();
        } else {
            if (desc.hideDownload===true || desc.hideDownload=="True" || desc.hideDownload=="true") {
                htmls.push("The downloads section has been deactivated by the authors. Please contact the dataset authors to get access.");
                $( "#pane3" ).html(htmls.join(""));
                $( "#pane3" ).show();
                $( "#tabLink3" ).show();
            } else if (desc.coordFiles===undefined) {
                htmls.push("<p>To download the data for datasets in this collection: open the collection, ");
                htmls.push("select a dataset in the list to the left, and navigate to the 'Data Download' tab. ");
                htmls.push("This information can also be accessed while viewing a dataset by clicking the 'Info &amp; Downloads' button.</p>");
                htmls.push("<p><b>To bulk download all datasets in this collection via rsync:</b><br>");
                htmls.push("<code style='display:inline-block; background:#f4f4f4; border:1px solid #ddd; padding:4px 8px; border-radius:3px; font-size:12px; user-select:all'>");
                htmls.push("rsync -av hgdownload.gi.ucsc.edu::cells/"+datasetInfo.name+"/ ./"+datasetInfo.name+"/");
                htmls.push("</code></p>");
                $( "#pane3" ).html(htmls.join(""));
                $( "#pane3" ).show();
                $( "#tabLink3" ).show();
            } else {
                if (desc.matrices) {
                    htmls.push("<p>");
                    for (var key in desc.matrices) {
                        var mat = desc.matrices[key];
                        buildLinkToMatrix(htmls, datasetInfo.name, mat.fileName, mat.label);
                    }
                    htmls.push("</p>");
                } else if (desc.matrixFile!==undefined && desc.matrixFile.endsWith(".mtx.gz")) {
                    htmls.push("<p>");
                    var matBaseName = desc.matrixFile.split("/").pop();
                    buildLinkToMatrix(htmls, datasetInfo.name, matBaseName, "dataset");
                    htmls.push("</p>");
                } else {
                    htmls.push("<p><b>Matrix:</b> <a href='"+cbUtil.dataUrl([datasetInfo.name, "exprMatrix.tsv.gz"]));
                    htmls.push("'>exprMatrix.tsv.gz</a>");
                }
                if (desc.unitDesc)
                    htmls.push("<br>Values in matrix are: "+desc.unitDesc);
                htmls.push("</p>");

                if (desc.rawMatrixFile) {
                    htmls.push("<p><b>Raw count matrix:</b> <a href='"+cbUtil.dataUrl([datasetInfo.name, desc.rawMatrixFile]));
                    htmls.push("'>"+desc.rawMatrixFile+"</a>");
                    if (desc.rawMatrixNote)
                        htmls.push("<br>"+desc.rawMatrixNote);
                    htmls.push("</p>");
                }

                htmls.push("<p><b>Cell meta annotations:</b> <a target=_blank href='"+cbUtil.dataUrl([datasetInfo.name, "meta.tsv"]));
                htmls.push("'>meta.tsv</a>");
                if (desc.metaNote)
                    htmls.push("<br>"+desc.metaNote);
                htmls.push("</p>");

                htmls.push("<p><b>Dimensionality reduction coordinates:</b><br>");
                for (let fname of desc.coordFiles)
                    htmls.push("<a target=_blank href='"+cbUtil.dataUrl([datasetInfo.name, fname])+"'>"+fname+"</a><br>");
                htmls.push("</p>");

                buildSupplFiles(desc, datasetInfo.name, htmls);

                htmls.push("<p><b>Dataset description</b>: ");
                htmls.push("<a target=_blank href='"+cbUtil.dataUrl([datasetInfo.name, "desc.json"])+"'>desc.json</a></p>");

                htmls.push("<p><b>Cell Browser configuration</b>: ");
                htmls.push("<a target=_blank href='"+cbUtil.dataUrl([datasetInfo.name, "dataset.json"])+"'>dataset.json</a></p>");

                htmls.push("<p><b>Bulk download via rsync:</b><br>");
                htmls.push("<code style='display:inline-block; background:#f4f4f4; border:1px solid #ddd; padding:4px 8px; border-radius:3px; font-size:12px; user-select:all'>");
                htmls.push("rsync -avzp hgdownload.gi.ucsc.edu::cells/"+datasetInfo.name+"/ ./"+datasetInfo.name+"/");
                htmls.push("</code></p>");

                htmls.push("<p><i><a target=_blank href='https://cellbrowser.readthedocs.io/en/master/load.html'>Help: Load matrix/meta into Seurat or Scanpy</a></i></p>");

                $( "#pane3" ).html(htmls.join(""));
                $( "#pane3" ).show();
                $( "#tabLink3" ).show();
            }

        }
    }

    function buildImagesPane(datasetInfo, desc) {
        if (!desc.imageSets) {
            $( "#tabLinkImg" ).hide();
            $( "#paneImg" ).hide();
            return;
        }

        let htmls = [];
        htmls.push("<h4>Supplemental high-resolution images</h4>");
        // TOC
        let catIdx = 0;
        htmls.push("<div style='padding-bottom:8px'>Jump to: ");
        for (let catInfo of desc.imageSets) {
            htmls.push("<a style='padding-left:12px' href='#imgCat"+catIdx+"'>"+catInfo.categoryLabel+"</a>");
            catIdx++;
        }
        htmls.push("</div>");

        if (desc.imageSetNote)
            htmls.push("<p>"+desc.imageSetNote+"<p>");

        // actual HTML
        catIdx = 0;
        for (let catInfo of desc.imageSets) {
            htmls.push("<div style='padding-top:6px; padding-bottom:4px' class='tpImgCategory'>");
            htmls.push("<a name='imgCat"+catIdx+"'></a>");
            catIdx++;
            htmls.push("<b>"+catInfo.categoryLabel+":</b><br>");
            let imgDir = cbUtil.dataUrl([datasetInfo.name, "images"])+"/";
            htmls.push("<div style='padding-left:1em; padding-top:4px' class='tpImgSets'>");

            for (let imgSet of catInfo.categoryImageSets) {
                if (imgSet.setLabel)
                    htmls.push("<b>"+imgSet.setLabel+"</b><br>");
                htmls.push("<div style='padding-left:1em;' class='tpImgSetLinks'>");

                if (imgSet.images) {
                    let imgLinks = [];
                    for (let img of imgSet.images) {
                        // the "Show: label only makes sense if there are any downloads at all
                        let imgPrefix = "";
                        if (imgSet.downloads!==undefined)
                            imgPrefix = "Show: ";
                        imgLinks.push(imgPrefix+"<a target=_blank href='"+imgDir+img.file+"'>"+img.label+"</a> ");
                    }
                    htmls.push(imgLinks.join(", "));
                }

                if (imgSet.downloads) {
                    let dlLinks = [];
                    for (let dl of imgSet.downloads) {
                        dlLinks.push("<a href='"+imgDir+dl.file+"' download>"+dl.label+"</a>");
                    }
                    htmls.push("<br><div>Download: ");
                    htmls.push(dlLinks.join(", "));
                    htmls.push("</div>");
                }
                htmls.push("</div>"); //  tpImgSetLinks
            }
            htmls.push("</div>"); //  tpImgSets
            htmls.push("</div>"); //  tpImgCategory
        }
        //htmls.push("</ul>");
        $( "#paneImg" ).html(htmls.join(""));
        $( "#paneImg" ).show();
        $( "#tabLinkImg" ).show();
    }

    function buildMethodsPane(datasetInfo, desc) {
        // methods panel
        //
        var htmls = [];
        if (desc.methods) {
            htmls.push("<p>");
            htmls.push(desc.methods);
            htmls.push("</p>");
        }
        if (desc.algParams) {
            htmls.push("<p><b>Algorithm parameters: </b>");
            let algParams = desc.algParams;
            if (algParams instanceof Object)
                algParams = Object.entries(algParams);

            for (let i=0; i<algParams.length; i++) {
                let key = algParams[i][0];
                let val = algParams[i][1];
                htmls.push(key+"="+val+", ");
            }
            htmls.push("</p>");
        }
        if (htmls.length!==0) {
            $( "#pane2" ).html(htmls.join(""));
            $( "#pane2" ).show();
            $( "#tabLink2" ).show();
        } else {
            $( "#pane2" ).hide();
            $( "#tabLink2" ).hide();
        }
    }

    function pageAtUcsc() {
        // return true if current page is at ucsc.edu
        return (window.location.hostname.endsWith("ucsc.edu"));
    }

    function buildClassification(htmls, datasetInfo, attrName, label, addSep) {
        if (datasetInfo[attrName]===undefined && (datasetInfo.facets===undefined || datasetInfo.facets[attrName]===undefined))
            return;

        var values;
        // in Nov 2022, the facets moved into their own object, old dataasets have them in the dataset itself as attributes
        if (datasetInfo.facets)
            values = datasetInfo.facets[attrName];
        else
            values = datasetInfo[attrName];

        if (values===undefined)
            values = [];

        htmls.push(label+"=" + values.join(","));
        if (addSep)
            htmls.push("; ");
    }

    function datasetDescToHtml(datasetInfo, desc) {
        /* given an object with keys title, abstract, pmid, etc, fill the dataset description tabs with html */
        if (!desc) // http errors call this with undefined
            return;

        let htmls = [];

        if (datasetInfo.name==="") // the root dataset
            $('#tabLink1').text("Overview");
        else
            $('#tabLink1').text("Abstract");

        if (desc.title) {
            htmls.push("<h4>");
            htmls.push(desc.title);
            htmls.push("</h4>");
        }
        if (desc.image) {
            htmls.push("<img style='float:right; padding-left:5px' src='");
            htmls.push(cbUtil.dataUrl([datasetInfo.name, desc.image[0]])+"'");
            if (desc.imageMap)
                htmls.push(" usemap='#clickmap'");
            htmls.push(" width='"+desc.image[1]+"' height='"+desc.image[2]+"'>");
        }
        if (desc.imageMap) {
            htmls.push('<map name="clickmap">');
            htmls.push(desc.imageMap);
            htmls.push('</map>');
        }

        if (desc.abstract) {
            htmls.push("<p>");
            htmls.push(desc.abstract);
            htmls.push("</p>");
        }
        else {
            // the top-level hardcoded dataset for non-hierarchy mode has the abstract in the
            // dataset config. It's a lot easier this way, so just pull it in here.
            htmls.push("<p>");
            htmls.push(datasetInfo.abstract);
            htmls.push("</p>");
        }

        if (desc.author) {
            htmls.push("<b>Author: </b> "+desc.author);
            htmls.push("<br>");
        }

        if (desc.authors) {
            htmls.push("<b>Authors: </b> "+desc.authors);
            htmls.push("<br>");
        }

        if (desc.lab) {
            htmls.push("<b>Lab: </b> "+desc.lab);
            htmls.push("<br>");
        }
        if (desc.institution) {
            htmls.push("<b>Institution: </b> "+desc.institution);
            htmls.push("<br>");
        }


        htmlAddLink(htmls, desc, "cbDoi");
        htmlAddLink(htmls, desc, "biorxiv_url");
        htmlAddLink(htmls, desc, "paper_url");
        htmlAddLink(htmls, desc, "other_url");
        htmlAddHubLinks(htmls, desc, datasetInfo.name);
        htmlAddLink(htmls, desc, "geo_series");
        htmlAddLink(htmls, desc, "pmid");
        htmlAddLink(htmls, desc, "dbgap");
        htmlAddLink(htmls, desc, "sra_study");
        htmlAddLink(htmls, desc, "bioproject");
        htmlAddLink(htmls, desc, "sra");
        htmlAddLink(htmls, desc, "doi");
        htmlAddLink(htmls, desc, "cap_project");
        htmlAddLink(htmls, desc, "arrayexpress");
        htmlAddLink(htmls, desc, "cirm_dataset");
        htmlAddLink(htmls, desc, "ega_study");
        htmlAddLink(htmls, desc, "ega_dataset");
        htmlAddLink(htmls, desc, "ena_project");
        htmlAddLink(htmls, desc, "hca_dcp");
        htmlAddLink(htmls, desc, "zenodo");
        htmlAddLink(htmls, desc, "psypheno");

        if (desc.urls) {
            for (let key in desc.urls)
                htmlAddLink(htmls, desc.urls, key, key);
        }

        if (desc.custom) {
            for (let key in desc.custom) {
                htmls.push("<b>"+key+": </b> "+desc.custom[key]);
                htmls.push("<br>");
            }
        }

        if (desc.submitter) {
            htmls.push("<b>Submitted by: </b> "+desc.submitter);
            if (desc.submission_date) {
                htmls.push(" ("+desc.submission_date);
                htmls.push(")");
            }
            if (desc.version)
                htmls.push(", Version "+desc.version);
            htmls.push("<br>");
        }

        if (desc.shepherd) {
            htmls.push("<b>UCSC Data Shepherd: </b> "+desc.shepherd);
            htmls.push("<br>");
        }
        if (desc.wrangler) {
            htmls.push("<b>UCSC Data Wrangler: </b> "+desc.wrangler);
            htmls.push("<br>");
        }

        // collections have no downloads tab, but multiomic-gbm wants supplementary files there, so make them appear
        buildSupplFiles(desc, datasetInfo.name, htmls);

        let topName = datasetInfo.name.split("/")[0];
        if (pageAtUcsc()) {
            if (datasetInfo.name!=="") {
                // Only do this if this is not the root dataset
                if ((datasetInfo.parents) && (datasetInfo.parents.length > 1)) {
                    // if the dataset is a collection
                    htmls.push("<b>Direct link to this collection for manuscripts: </b> https://"+topName+".cells.ucsc.edu");
                    htmls.push("<br>");
                }
                else {
                    htmls.push("<b>Direct link to this plot for manuscripts: </b> https://"+topName+".cells.ucsc.edu");
                    htmls.push("<br>");
                }

            if(DEBUG) console.log(datasetInfo);

            if ( datasetInfo.atacSearch) {
                    htmls.push("<b>ATAC-seq search gene models: </b>" + datasetInfo.atacSearch);
                    htmls.push("<br>");
            }

            htmls.push("<b>Dataset classification: </b>");

            buildClassification(htmls, datasetInfo, "body_parts", "Organs", true);
            buildClassification(htmls, datasetInfo, "diseases", "Diseases", true);
            buildClassification(htmls, datasetInfo, "organisms", "Organism", true);
            buildClassification(htmls, datasetInfo, "life_stages", "Life Stage", true);
            buildClassification(htmls, datasetInfo, "domains", "Scientific Domain", true);
            buildClassification(htmls, datasetInfo, "sources", "Source Database", false);
            buildClassification(htmls, datasetInfo, "assay", "Assay", false);

            htmls.push("<p style='padding-top: 8px'>If you use the Cell Browser of this dataset, please cite the " +
                    "original publication and " +
                    "<a href='https://academic.oup.com/bioinformatics/article/37/23/4578/6318386' target=_blank>" +
                    "Speir et al. 2021</a>. Feedback? Email us at <a href='cells@ucsc.edu' " +
                    "target='_blank'>cells@ucsc.edu</a>."+
                    "</p>");

            htmls.push("<p style='padding-top: 8px'><small>Cell Browser dataset ID: "+datasetInfo.name+
                    "</small></p>");

            }
        }

        $( "#pane1" ).html(htmls.join(""));

        buildMethodsPane(datasetInfo, desc);
        buildDownloadsPane(datasetInfo, desc);
        buildImagesPane(datasetInfo, desc);

        $("#tpOpenDialogTabs").tabs("refresh");
        //.tabs("option", "active", 0) does not do the color change of the tab so doing this instead
        $("#tabLink1").click();
        $("area").click( function(ev) {
            var dsName = ev.target.href.split("/").pop();
            loadDataset(gOpenDataset.name+"/"+dsName, true);
            $(".ui-dialog-content").dialog("close");
            ev.preventDefault();
        });

    }

    function getFacetString(ds, facetName) {
        /* search for an attribute under ds.facets or directly under ds, for backwards compatibility, and return as a |-sep string */
        let facets = [];
        if (ds.facets!==undefined && ds.facets[facetName]!==undefined)
            facets =  ds.facets[facetName];
        if (ds[facetName]!==undefined)
            facets =  ds[facetName];
        facets = cleanStrings(facets);
        let facetStr = facets.join("|");
        return facetStr;
    }
    function buildListPanel(datasetList, listGroupHeight, leftPaneWidth, htmls, selName) {
        /* make a dataset list and append its html lines to htmls */
        htmls.push("<div id='tpDatasetList' class='list-group' style='float: left; margin-top: 1em; height:"+listGroupHeight+"px; overflow-y:scroll; width:"+leftPaneWidth+"px'>");
        if (!datasetList || datasetList.length===0) {
            alert("No datasets are available. Please make sure that at least one dataset does not set visibility=hide "+
                " or that at least one collection is defined. Problems? -> cells@ucsc.edu");
            return;
        }

        var selIdx = 0;
        for (var i = 0; i < datasetList.length; i++) {
            var dataset = datasetList[i];

            var clickClass = "tpDatasetButton";
            if (dataset.isCollection)
                clickClass = "tpCollectionButton";
            if (dataset.name===selName || (selName===undefined && i===0)) {
                clickClass += " active";
                selIdx = i;
            }

            let bodyPartStr = getFacetString(dataset, "body_parts");
            let disStr = getFacetString(dataset, "diseases");
            let orgStr = getFacetString(dataset, "organisms");
            let projStr = getFacetString(dataset, "projects");
            let domStr = getFacetString(dataset, "domains");
            let lifeStr = getFacetString(dataset, "life_stages");
            let assayStr = getFacetString(dataset, "assays");
            let sourceStr = getFacetString(dataset, "sources");

            var line = "<a id='tpDatasetButton_"+i+"' "+
                "data-name='"+dataset.name+"' "+
                "data-body='"+bodyPartStr+"' "+
                "data-dis='"+disStr+"' "+
                "data-org='"+orgStr+"' "+
                "data-proj='"+projStr+"' "+
                "data-dom='"+domStr+"' "+
                "data-source='"+sourceStr+"' "+
                "data-stage='"+lifeStr+"' "+
                "data-assay='"+assayStr+"' "+
                "role='button' class='tpListItem list-group-item "+clickClass+"' data-datasetid='"+i+"'>"; // bootstrap seems to remove the id
            htmls.push(line);

            if (!dataset.isSummary)
                htmls.push('<button type="button" class="btn btn-primary btn-xs load-dataset" data-placement="bottom">Open</button>');

            if (dataset.sampleCount!==undefined) {
                var countDesc = prettyNumber(dataset.sampleCount);
                htmls.push("<span class='badge' style='background-color: #888'>"+countDesc+"</span>");
            }

            if (dataset.datasetCount!==undefined) {
                htmls.push("<span class='badge' style='background-color: #28a745'>"+dataset.datasetCount+" datasets</span>");
            }

            if (dataset.collectionCount!==undefined) {
                htmls.push("<span class='badge' style='background-color: #188725'>"+dataset.collectionCount+" collections</span>");
            }

            // the dataset is only shown here, it lives in another collection (conf setting 'links')
            // The chain icon is an inline SVG, as we have no icon font for it, see htmlAddInfoIcon()
            if (dataset.isLink) {
                let linkIcon = '<svg style="width:11px;height:11px;vertical-align:-1px" fill="currentColor" '+
                    'xmlns="http://www.w3.org/2000/svg" viewBox="0 0 640 640"><!--!Font Awesome Free v7.3.1 by '+
                    '@fontawesome - https://fontawesome.com License - https://fontawesome.com/license/free '+
                    'Copyright 2026 Fonticons, Inc.--><path d="M451.5 160C434.9 160 418.8 164.5 404.7 172.7C388.9 '+
                    '156.7 370.5 143.3 350.2 133.2C378.4 109.2 414.3 96 451.5 96C537.9 96 608 166 608 252.5C608 '+
                    '294 591.5 333.8 562.2 363.1L491.1 434.2C461.8 463.5 422 480 380.5 480C294.1 480 224 410 224 '+
                    '323.5C224 322 224 320.5 224.1 319C224.6 301.3 239.3 287.4 257 287.9C274.7 288.4 288.6 303.1 '+
                    '288.1 320.8C288.1 321.7 288.1 322.6 288.1 323.4C288.1 374.5 329.5 415.9 380.6 415.9C405.1 '+
                    '415.9 428.6 406.2 446 388.8L517.1 317.7C534.4 300.4 544.2 276.8 544.2 252.3C544.2 201.2 '+
                    '502.8 159.8 451.7 159.8zM307.2 237.3C305.3 236.5 303.4 235.4 301.7 234.2C289.1 227.7 274.7 '+
                    '224 259.6 224C235.1 224 211.6 233.7 194.2 251.1L123.1 322.2C105.8 339.5 96 363.1 96 '+
                    '387.6C96 438.7 137.4 480.1 188.5 480.1C205 480.1 221.1 475.7 235.2 467.5C251 483.5 269.4 '+
                    '496.9 289.8 507C261.6 530.9 225.8 544.2 188.5 544.2C102.1 544.2 32 474.2 32 387.7C32 346.2 '+
                    '48.5 306.4 77.8 277.1L148.9 206C178.2 176.7 218 160.2 259.5 160.2C346.1 160.2 416 230.8 416 '+
                    '317.1C416 318.4 416 319.7 416 321C415.6 338.7 400.9 352.6 383.2 352.2C365.5 351.8 351.6 '+
                    '337.1 352 319.4C352 318.6 352 317.9 352 317.1C352 283.4 334 253.8 307.2 237.5z"/></svg>';
                htmls.push("<span class='badge' style='background-color: #6c757d' "+
                    "title='This dataset is part of another collection and is shown here as well'>"+
                    linkIcon+"</span>");
            }

            //if (dataset.tags!==undefined) {
                //for (var tagI = 0; tagI < dataset.tags.length; tagI++) {
                    //var tag = dataset.tags[tagI];
                    //if (tag==="smartseq2" || tag==="ATAC" || tag==="10x")
                        //continue
                    //htmls.push("<span class='badge'>"+tag+"</span>");
                //}
            //}
            var labelAttr = dataset.shortLabel.replace(/&/g, '&amp;').replace(/"/g, '&quot;');
            htmls.push('<span class="tpDatasetLabel" data-label="' + labelAttr + '">' + dataset.shortLabel + '</span></a>');
        }
        htmls.push("</div>"); // list-group
        return selIdx;
    }

    function getDatasetAttrs(datasets, attrName) {
        /* return an array of (attrName, "attrName (count)") of all attrNames (e.g. body_parts) in a dataset array */
        var valCounts = {};
        for (let i=0; i < datasets.length; i++) {
            let facetObj = datasets[i];
            if (facetObj.facets) // facets can be stored on the objects (old) or on a separate ds.facets object (new)
                facetObj = facetObj.facets;

            if (facetObj[attrName]===undefined)
                continue
            for (let bp of facetObj[attrName])
                if (bp in valCounts)
                    valCounts[bp]++;
                else
                    valCounts[bp] = 1;
        }

        let allValues = keys(valCounts);
        allValues.sort();

        var valLabels = {};
        for (let i=0; i < allValues.length; i++) {
            var key = allValues[i];
            var count = valCounts[key];
            var labelKey = key;
            if (labelKey==="")
                labelKey = "-empty-"
            var label = labelKey+" ("+count+")"
            valLabels[key] = label;
        }
        return Object.entries(valLabels);
    }

    // facets of the top-level datasets, added to the search.json documents
    const cSearchFacets = ['assays', 'domains', 'projects', 'life_stages'];
    // facets that the search can be limited to, with the label of the button, see showFacetChips()
    const cSearchFacetLabels = [['organisms', 'Species'], ['body_parts', 'Organ'], ['diseases', 'Disease'],
        ['assays', 'Assay'], ['projects', 'Project'], ['life_stages', 'Life stage'], ['domains', 'Domain']];

    function loadSearchIndex(datasetList, onDone) {
        /* fetch search.json once and build a MiniSearch index; cache for the session.
         * datasetList is the top-level collection: its facets (assays etc.) are added to the documents,
         * a child dataset gets the facets of its top-level dataset. */
        if (gSearchIndex) { onDone(gSearchIndex); return; }
        gSearchIndexCallbacks.push(onDone);
        if (gSearchIndexLoading) return;
        gSearchIndexLoading = true;
        $.getJSON(cbUtil.dataUrl("search.json"), function(docs) {
            var topByName = {};
            for (var ds of (datasetList || []))
                topByName[ds.name] = ds;
            for (var doc of docs) {
                var top = topByName[doc.parent || doc.name] || {};
                // search.json can have some of these already (cbBuild adds "spatial" to assays), keep both
                for (var facet of cSearchFacets)
                    doc[facet] = ((doc[facet] || "") + " " + (top[facet] || []).join(" ")).trim();
            }
            var ms = new MiniSearch({
                // "name" is the dataset directory, e.g. "whole-brain-perturb"; the tokenizer splits it on "-"
                fields: ['name', 'shortLabel', 'title', 'abstract', 'paper', 'organisms', 'body_parts',
                         'diseases', 'lab', 'submitter', 'authors', 'institution',
                         'geo_series', 'arrayexpress', 'sra_study', 'bioproject',
                         'ega_study', 'ega_dataset', 'hca_dcp', 'zenodo', 'dbgap',
                         'pmid', 'pmcid', 'doi', 'psypheno', 'tags'].concat(cSearchFacets),
                storeFields: ['name', 'shortLabel', 'md5', 'parent', 'title', 'authors', 'institution', 'lab', 'submitter', 'paper',
                             'geo_series', 'pmid', 'pmcid', 'doi',
                             'arrayexpress', 'sra_study', 'bioproject', 'ega_study', 'ega_dataset', 'hca_dcp', 'zenodo', 'dbgap',
                             'psypheno', 'snippet'],
                searchOptions: {
                    boost: { name: 3, title: 3, shortLabel: 3, assays: 6,
                             geo_series: 2, arrayexpress: 2, sra_study: 2, bioproject: 2,
                             ega_study: 2, ega_dataset: 2, hca_dcp: 2, zenodo: 2, dbgap: 2,
                             psypheno: 2,
                             pmid: 2, pmcid: 2, doi: 2,
                             abstract: 0.5 },
                    // every word must match. With OR, "whole brain perturb" matched 573 documents
                    combineWith: 'AND',
                    // only the last word can be a prefix: it is the one still being typed
                    prefix: function(term, i, terms) { return i === terms.length - 1; },
                    // allow one typo, but only in longer words: short words matched too much
                    fuzzy:  function(term) { return term.length >= 6 ? 0.2 : false; },
                }
            });
            ms.addAll(docs);
            gSearchIndex = ms;
            gSearchIndexLoading = false;
            gSearchIndexCallbacks.forEach(function(cb) { cb(ms); });
            gSearchIndexCallbacks = [];
        }).fail(function() {
            // search.json absent — fall back to local substring search
            gSearchIndexLoading = false;
            gSearchIndexCallbacks.forEach(function(cb) { cb(null); });
            gSearchIndexCallbacks = [];
        });
    }

    function highlightTerms(html, terms) {
        /* wrap each term in <mark> tags, skipping matches inside HTML tag attributes */
        if (!terms || terms.length === 0) return html;
        var escaped = terms.map(function(t) {
            return t.replace(/[-\/\\^$*+?.()|[\]{}]/g, '\\$&');
        });
        var re = new RegExp('(' + escaped.join('|') + ')(?![^<]*>)', 'gi');
        return html.replace(re, '<mark>$1</mark>');
    }

    function extractSnippet(text, terms, maxLen) {
        /* return a context window around the first matching term, with the term highlighted */
        if (!text) return '';
        var ltext = text.toLowerCase();
        var bestPos = -1;
        for (var i = 0; i < terms.length; i++) {
            var pos = ltext.indexOf(terms[i]);
            if (pos !== -1 && (bestPos === -1 || pos < bestPos))
                bestPos = pos;
        }
        var start, end, truncated;
        if (bestPos === -1) {
            // term not found literally (fuzzy/prefix match or match is beyond stored text)
            return 'Match beyond available preview…';
        } else {
            var contextBefore = Math.floor(maxLen / 3);
            start = Math.max(0, bestPos - contextBefore);
            end = Math.min(text.length, start + maxLen);
        }
        var snippet = (start > 0 ? '…' : '') + text.substring(start, end) + (end < text.length ? '…' : '');
        return highlightTerms(snippet, terms);
    }

    function getMatchSnippet(result, terms) {
        /* return an HTML snippet showing where the match occurred, or '' if only the label matched */
        var labelFields = {shortLabel: true, name: true, parent: true, md5: true};
        var matchedNonLabel = [];
        Object.keys(result.match || {}).forEach(function(term) {
            (result.match[term] || []).forEach(function(field) {
                if (!labelFields[field] && matchedNonLabel.indexOf(field) === -1)
                    matchedNonLabel.push(field);
            });
        });
        if (matchedNonLabel.length === 0) return '';
        // accessions: show highlighted value with a label prefix
        var accessions = [
            ['geo_series',   'GEO'],
            ['pmid',         'PubMed'],
            ['pmcid',        'PMC'],
            ['doi',          'DOI'],
            ['arrayexpress', 'ArrayExpress'],
            ['sra_study',    'SRA'],
            ['bioproject',   'BioProject'],
            ['ega_study',    'EGA Study'],
            ['ega_dataset',  'EGA Dataset'],
            ['hca_dcp',      'HCA'],
            ['zenodo',       'Zenodo'],
            ['dbgap',        'dbGaP'],
            ['psypheno',     'SSPsyGene'],
        ];
        for (var i = 0; i < accessions.length; i++) {
            var field = accessions[i][0], label = accessions[i][1];
            if (matchedNonLabel.indexOf(field) !== -1 && result[field])
                return label + ': ' + highlightTerms(result[field], terms);
        }
        // text fields: show a context window with the match highlighted
        if (matchedNonLabel.indexOf('authors') !== -1 && result.authors)
            return extractSnippet(result.authors, terms, 50);
        if (matchedNonLabel.indexOf('institution') !== -1 && result.institution)
            return extractSnippet(result.institution, terms, 50);
        if (matchedNonLabel.indexOf('lab') !== -1 && result.lab)
            return extractSnippet(result.lab, terms, 50);
        if (matchedNonLabel.indexOf('submitter') !== -1 && result.submitter)
            return extractSnippet(result.submitter, terms, 50);
        if (matchedNonLabel.indexOf('paper') !== -1 && result.paper)
            return extractSnippet(result.paper, terms, 60);
        if (matchedNonLabel.indexOf('title') !== -1 && result.title)
            return extractSnippet(result.title, terms, 70);
        if (matchedNonLabel.indexOf('abstract') !== -1 && result.snippet)
            return 'Abstract: ' + extractSnippet(result.snippet, terms, 80);
        return '';
    }

    // the dataset dialog's faceting filters: combobox id and URL variable
    const cDatasetFilters = [
        ["tpBodyCombo", "bp"], ["tpDisCombo", "dis"], ["tpOrgCombo", "org"], ["tpProjCombo", "proj"],
        ["tpStageCombo", "stage"], ["tpDomCombo", "dom"], ["tpAssayCombo", "assay"], ["tpSourceCombo", "source"]
    ];

    function clearDatasetFilters() {
        /* reset all dataset filters and show all datasets again */
        var urlArgs = {};
        for (var [comboId, urlVar] of cDatasetFilters) {
            $("#"+comboId).val([]).trigger("chosen:updated");
            urlArgs[urlVar] = null;
        }
        changeUrl(urlArgs);
        filterDatasetsDom();
    }

    const cFilterCategories = ["Body", "Dis", "Org", "Proj", "Stage", "Dom", "Assay", "Source"];

    function readDatasetFilters() {
        /* return the values selected in the filter dropdowns: {vals: {category: [cleaned values]}, count: n} */
        var filtVals = {};
        var activeFilterCount = 0;
        for (var category of cFilterCategories) {
            var vals = $("#tp"+category+"Combo").val();
            if (vals===undefined || vals===null)
                vals = [];
            activeFilterCount += vals.length;

            // strip special chars
            var cleanVals = [];
            for (var val of vals)
                cleanVals.push(cleanString(val));

            filtVals[category] = cleanVals;
        }
        return {vals: filtVals, count: activeFilterCount};
    }

    function datasetPassesFilters(el, filters) {
        /* true if the dataset list element el has one of the selected values in every filter category */
        for (var category of cFilterCategories) {
            var filtList = filters.vals[category];
            if (filtList.length===0)
                continue;
            var domList = el.getAttribute("data-"+category.toLowerCase()) || "";
            let found = false;
            for (var filtVal of filtList)
                if (domList.indexOf(filtVal)!=-1)
                    found = true;
            if (!found)
                return false;
        }
        return true;
    }

    function updateFilterNote(activeFilterCount) {
        /* note next to the "Filters" header, so active filters are visible when it is collapsed */
        var noteEl = $('#tpFilterNote');
        if (activeFilterCount===0)
            noteEl.empty();
        else {
            var filtWord = (activeFilterCount===1 ? " filter is" : " filters are");
            noteEl.html(": "+activeFilterCount+filtWord+" active, "+
                "<span id='tpFilterClear' class='link'>click here to clear filters and show all datasets</span>");
            $('#tpFilterClear').click(function(ev) {
                ev.preventDefault(); // a click inside <summary> would also open/close the filters
                clearDatasetFilters();
            });
        }
    }

    function filterDatasetsDom() {
        /* keep only datasets that fulfill the filters. If there is text in the search box,
         * re-run the search instead: it applies the filters to its results. */
        var query = ($("#tpDatasetSearch").val() || "").trim();
        if (query !== "" && gRunDatasetSearch) {
            gRunDatasetSearch(query);
            return;
        }

        var filters = readDatasetFilters();
        let elList = $(".tpListItem");
        var shownCount = 0;
        var hideCount = 0;
        for (let el of elList) {
            // never touch the first/summary element
            if (el.getAttribute("data-body")==="summary")
                continue
            if (datasetPassesFilters(el, filters)) {
                el.style.display="";
                shownCount++;
            }
            else {
                el.style.display="none";
                hideCount++;
            }
        }
        if (hideCount!==0)
            $('#tpDatasetCount').text("(filters active, "+shownCount+" datasets shown)");
        else
            $('#tpDatasetCount').text("("+shownCount+" dataset collections)");

        updateFilterNote(filters.count);
    }

    function openDatasetDialog(openDsInfo, selName, openTab) {
    /* build dataset open dialog,
     * - openDsInfo is the currently open object or a collection.
     * - selName is the currently selected dataset in this list
     * - openTab is optional, "images" opens the image tab
     */

        var datasetList = [];
        var listGroupHeight = 0;
        var leftPaneWidth = 400;
        var title = "Choose Cell Browser Dataset";

        // inline functions
        function openCollOrDataset(selDatasetIdx) {
            /* click handler, opens either a collection or a dataset. Both change the URL, which adds the
             * history entry that the browser's back button returns to. */
            var dsInfo = datasetList[selDatasetIdx];
            var datasetName = dsInfo.name;
            if (dsInfo.isCollection)
                showCollectionDialog(datasetName);
            else
                loadDataset(datasetName, true, dsInfo.md5);
            $(".ui-dialog-content").dialog("close");
            //changeUrl({"bp":null});
        }

        function buildFilter(html, filterVals, filterLabel, urlVar, comboId, comboLabel) {
            /* build html for a faceting filter */
            if (filterVals.length==0)
                return false;
            html.push("<div style='min-width:0'>");
            html.push("<div style='margin-bottom:2px; font-size:12px; color:#555'>"+filterLabel+"</div>");
            let selPar = getVar(urlVar);
            let filtList = [];
            if (selPar && selPar!=="")
                filtList = resolveFilterVals(selPar, filterVals);
            buildComboBox(html, comboId, filterVals, filtList, comboLabel, 200, {multi:true});
            html.push("</div>");
            return true;
        }

        function connectOpenPane(selDatasetIdx, datasetList) {
            /* set all the click handlers for the left open dataset pane */
            $("button.list-group-item").eq(selDatasetIdx).css("z-index", "1000"); // fix up first overlap
            $("button.list-group-item").keypress(function(e) {
                // load the current dataset when the user presses Return
                if (e.which === '13') {
                    openCollOrDataset(selDatasetIdx);
                }
            });
            $(".list-group-item").click( function (ev) {
                selDatasetIdx = parseInt($(this).data('datasetid')); // index of clicked dataset
                $(".list-group-item").removeClass("active");
                $('#tpDatasetButton_'+selDatasetIdx).bsButton("toggle"); // had to rename .button() in index.html
                var datasetInfo = datasetList[selDatasetIdx];
                openDatasetLoadPane(datasetInfo);
            });
            $(".list-group-item").dblclick( function(ev) {
                selDatasetIdx = parseInt($(this).data('datasetid'));
                openCollOrDataset(selDatasetIdx);
            });
            $(".load-dataset").click( function (ev) {
                ev.preventDefault();
                ev.stopPropagation();
                selDatasetIdx = parseInt($(this).parents('.list-group-item').data('datasetid'));
                openCollOrDataset(selDatasetIdx);
                return false;
            });
            $(".list-group-item").focus( function (event) {
                selDatasetIdx = parseInt($(event.target).data('datasetid')); // index of clicked dataset
                // bootstrap has a bug where the blue selection frame is hidden by neighboring buttons
                // Working around this here by bumping up the current z-index.
                $("button.list-group-item").css("z-index", "0");
                $("button.list-group-item").eq(selDatasetIdx).css("z-index", "1000");
            });
        }

        function onFilterChange(ev) {
            /* called when user changes a filter: updates list of datasets shown */
            var filtNames = $(this).val() || [];

            var param = null;
            for (var [comboId, urlVar] of cDatasetFilters)
                if (this.id===comboId)
                    param = urlVar;

            // change the URL
            // slugs joined by comma: a space separator breaks any value that
            // contains a space (see resolveFilterVals)
            var filtArg = filtNames.map(slugify).join(",");
            var urlArgs = {}
            urlArgs[param] = filtArg;
            changeUrl(urlArgs);
            filterDatasetsDom();
        }

        function setListOrder(names) {
            /* move the dataset list items into the order of names (best match first), the rest after them
             * in their original order. names=null restores the original order. */
            var items = $(".tpListItem").get();
            if (items.length === 0) return;
            var rank = {};
            (names || []).forEach(function(name, i) { rank[name] = i; });
            items.sort(function(a, b) {
                var ra = rank[a.getAttribute("data-name")], rb = rank[b.getAttribute("data-name")];
                // the summary item always stays at the top
                if (a.getAttribute("data-body") === "summary") ra = -1;
                if (b.getAttribute("data-body") === "summary") rb = -1;
                if (ra === undefined) ra = Infinity;
                if (rb === undefined) rb = Infinity;
                if (ra !== rb) return ra - rb;
                return a.getAttribute("data-datasetid") - b.getAttribute("data-datasetid");
            });
            var parent = items[0].parentNode;
            items.forEach(function(el) { parent.appendChild(el); });
        }

        function clearSearchDom() {
            /* remove everything the search added to the dataset list */
            $(".tpSearchChild").remove();
            $(".tpSearchHint").remove();
            $(".tpSearchMore").remove();
            $(".tpDatasetLabel").each(function() {
                var orig = this.getAttribute("data-label");
                if (orig) this.innerHTML = orig;
            });
        }

        function applySearchResults(nameSet, childMap, resultMap, terms, opts) {
            /* show only the datasets in nameSet or childMap. opts.order: dataset names, best first.
             * opts.weak: names that match only in the abstract, folded away behind a "show more" link.
             * opts.note: text after the match count */
            childMap = childMap || {};
            resultMap = resultMap || {};
            terms = terms || [];
            opts = opts || {};
            var weak = opts.weak || {};
            clearSearchDom();
            setListOrder(opts.order || null);
            var filters = readDatasetFilters();
            var filteredOut = 0; // matches hidden by the filter dropdowns
            var matchCount = 0;
            $(".tpListItem").each(function() {
                if (this.getAttribute("data-body") === "summary") return;
                var name = this.getAttribute("data-name");
                var shown = name && (nameSet[name] !== undefined || childMap[name]);
                if (shown && !datasetPassesFilters(this, filters)) {
                    shown = false;
                    filteredOut++;
                }
                this.style.display = shown ? "" : "none";
                if (!shown) return;
                matchCount++;
                // highlight shortLabel and show match hint
                if (terms.length > 0) {
                    var $label = $(this).find(".tpDatasetLabel");
                    if ($label.length) {
                        var orig = $label.attr("data-label") || $label.html();
                        $label.html(highlightTerms(orig, terms));
                    }
                    var result = resultMap[name];
                    if (result) {
                        var snippet = getMatchSnippet(result, terms);
                        if (snippet)
                            $(this).append('<div class="tpSearchHint" style="font-size:11px; color:#888; margin-top:1px; overflow:hidden; text-overflow:ellipsis; white-space:nowrap">' + snippet + '</div>');
                    }
                }
                if (childMap[name]) {
                    var children = childMap[name];
                    var n = children.length;
                    var $details = $('<details class="tpSearchChild" style="border-left:3px solid #ddd; margin:0 0 2px 8px; padding-left:8px"></details>');
                    var $summary = $('<summary style="cursor:pointer; padding:4px 0; color:#555; font-size:12px; list-style:none; display:flex; align-items:center; gap:6px">' +
                        '<span class="badge" style="background:#888">' + n + '</span>' +
                        ' matching sub-dataset' + (n > 1 ? 's' : '') +
                        ' <span class="tpChildArrow" style="font-size:10px; display:inline-block">&#9654;</span>' +
                        '</summary>');
                    var $childList = $('<div style="padding-top:4px"></div>');
                    children.forEach(function(child) {
                        var label = child.shortLabel || child.name.split('/').pop();
                        var highlightedLabel = terms.length > 0 ? highlightTerms(label, terms) : label;
                        var childResult = resultMap[child.name];
                        var childSnippet = (childResult && terms.length > 0) ? getMatchSnippet(childResult, terms) : "";
                        var $item = $('<a role="button" class="list-group-item tpDatasetButton" style="padding:4px 8px; font-size:13px"></a>')
                            .html('<button type="button" class="btn btn-primary btn-xs load-dataset">Open</button>' + highlightedLabel +
                                  (childSnippet ? '<div class="tpSearchHint" style="font-size:11px; color:#888; margin-top:1px; overflow:hidden; text-overflow:ellipsis; white-space:nowrap">' + childSnippet + '</div>' : ''));
                        $item.on('click', function() {
                            var info = { name: child.name, shortLabel: child.shortLabel,
                                         md5: child.md5 || '', hasFiles: ["datasetDesc"] };
                            openDatasetLoadPane(info);
                        });
                        $item.find('button').on('click', function(ev) {
                            ev.stopPropagation();
                            loadDataset(child.name, true, child.md5);
                            $(".ui-dialog-content").dialog("close");
                        });
                        $childList.append($item);
                    });
                    $details.append($summary).append($childList);
                    $details.on('toggle', function() {
                        $(this).find('.tpChildArrow').css('transform', this.open ? 'rotate(90deg)' : '');
                    });
                    $(this).after($details);
                }
            });

            // datasets that only mention the words in their abstract: hide them behind a link
            var $weakItems = $(".tpListItem").filter(function() {
                return this.style.display !== "none" && weak[this.getAttribute("data-name")];
            });
            var weakCount = $weakItems.length;
            if (weakCount > 0 && weakCount < matchCount) {
                $weakItems.each(function() {
                    this.style.display = "none";
                    $(this).next(".tpSearchChild").hide();
                });
                var $more = $('<a role="button" class="list-group-item tpSearchMore" style="color:#337ab7; font-size:12px; padding:6px 10px"></a>')
                    .text("Show " + weakCount + " more dataset" + (weakCount > 1 ? "s" : "") +
                          " that only mention" + (weakCount > 1 ? "" : "s") + " this in the abstract");
                $more.on("click", function() {
                    $weakItems.each(function() {
                        this.style.display = "";
                        $(this).next(".tpSearchChild").show();
                    });
                    $more.remove();
                });
                $weakItems.first().before($more);
                matchCount -= weakCount;
            } else
                weakCount = 0;

            var countText = matchCount + " dataset" + (matchCount === 1 ? "" : "s") + " match";
            if (matchCount === 1) countText += "es";
            if (weakCount > 0)
                countText += ", " + weakCount + " more mention it";
            if (filteredOut > 0)
                countText += "; " + filteredOut + " more hidden by the filters";
            if (opts.note)
                countText += "; " + opts.note;
            $("#tpDatasetCount").text("(" + countText + ")");
            updateFilterNote(filters.count);
        }

        function runLocalSearch(q) {
            var lq = q.toLowerCase();
            var nameSet = {};
            for (var i = 0; i < datasetList.length; i++) {
                var ds = datasetList[i];
                if (ds.isSummary) continue;
                var hay = [
                    ds.shortLabel || "",
                    (ds.organisms || []).join(" "),
                    (ds.body_parts || []).join(" "),
                    (ds.diseases || []).join(" "),
                    (ds.tags || []).join(" "),
                    ds.lab || "",
                    ds.submitter || ""
                ].join(" ").toLowerCase();
                if (hay.indexOf(lq) !== -1)
                    nameSet[ds.name] = 1;
            }
            applySearchResults(nameSet);
        }

        function searchTokens(text) {
            /* lowercase words of text, split like the MiniSearch tokenizer. Text in () is dropped,
             * so "Mouse (M. musculus)" is just "mouse" */
            return text.toLowerCase().replace(/\([^)]*\)/g, " ").split(/[\s\p{P}]+/u).filter(Boolean);
        }

        function phrasePos(tokens, phrase) {
            /* index of the word sequence phrase in tokens, or -1 */
            for (var i = 0; i + phrase.length <= tokens.length; i++) {
                var found = true;
                for (var j = 0; j < phrase.length; j++)
                    if (tokens[i+j] !== phrase[j]) { found = false; break; }
                if (found) return i;
            }
            return -1;
        }

        function getFacetValues() {
            /* all facet values of the datasets in this list: [{field, label, value, tokens, key}] */
            if (facetValues) return facetValues;
            facetValues = [];
            var seen = {};
            for (var [field, label] of cSearchFacetLabels) {
                for (var ds of datasetList) {
                    for (var val of (ds[field] || [])) {
                        var tokens = searchTokens(String(val));
                        var key = field + "|" + tokens.join(" ");
                        if (tokens.length === 0 || seen[key]) continue;
                        seen[key] = true;
                        var shown = String(val).replace(/\([^)]*\)/g, "").trim();
                        facetValues.push({field: field, label: label, value: shown, tokens: tokens, key: key});
                    }
                }
            }
            return facetValues;
        }

        function findFacetMatches(tokens) {
            /* facet values whose words appear in tokens, in the same order. A value inside a longer match
             * of the same field is skipped: "whole brain" gives Organ: whole brain, not also Organ: brain */
            var matches = getFacetValues().filter(function(fv) { return phrasePos(tokens, fv.tokens) !== -1; });
            return matches.filter(function(fv) {
                return !matches.some(function(other) {
                    return other !== fv && other.field === fv.field && other.tokens.length > fv.tokens.length &&
                        phrasePos(other.tokens, fv.tokens) !== -1;
                });
            });
        }

        function showFacetChips(q, matches) {
            /* the "Limit to:" buttons under the search box, one per facet value found in the query.
             * A pressed button searches its words only in that facet, a second click undoes it. */
            var $div = $("#tpSearchFacets");
            if (matches.length === 0) {
                $div.empty().hide();
                return;
            }
            $div.empty().append("<span style='margin-right:4px'>Limit to:</span>");
            matches.forEach(function(fv) {
                var isOn = facetLocks[fv.key] !== undefined;
                var $chip = $("<button type='button' class='tpFacetChip'></button>")
                    .text(fv.label + ": " + fv.value + (isOn ? " \u00d7" : ""))
                    .attr("title", isOn ?
                        "Click to search \"" + fv.tokens.join(" ") + "\" in all text again" :
                        "Only find datasets where " + fv.label + " is \"" + fv.value + "\", not those that only mention it")
                    .css({"border": "1px solid " + (isOn ? "#337ab7" : "#bbb"), "border-radius": "10px",
                          "background": isOn ? "#337ab7" : "#fff", "color": isOn ? "#fff" : "#333",
                          "padding": "0 8px", "margin": "0 4px 2px 0", "font-size": "12px"});
                $chip.on("click", function() {
                    if (isOn)
                        delete facetLocks[fv.key];
                    else
                        facetLocks[fv.key] = fv;
                    $("#tpDatasetSearch").focus(); // so typing goes on in the search box
                    runSearch(q);
                });
                $div.append($chip);
            });
            $div.show();
        }

        function runSearch(q) {
            loadSearchIndex(datasetList, function(ms) {
                if (ms) {
                    var tokens = searchTokens(q);
                    var facetMatches = findFacetMatches(tokens);
                    // forget pressed facet buttons whose words are no longer in the query
                    for (var key of Object.keys(facetLocks))
                        if (!facetMatches.some(function(fv) { return fv.key === key; }))
                            delete facetLocks[key];
                    showFacetChips(q, facetMatches);

                    // the words of a pressed facet button are searched only in that facet field,
                    // without typos or prefixes. The other words are searched as usual.
                    var subQueries = [];
                    var freeTokens = tokens.slice();
                    for (var fv of Object.values(facetLocks)) {
                        var pos = phrasePos(freeTokens, fv.tokens);
                        if (pos !== -1)
                            freeTokens.splice(pos, fv.tokens.length);
                        subQueries.push({queries: fv.tokens, fields: [fv.field], combineWith: 'AND',
                                         prefix: false, fuzzy: false});
                    }

                    // all words must match (the index default). If nothing does, accept any word.
                    // MiniSearch has no "limit" option, all results come back, sorted by score.
                    var note = "";
                    var results;
                    if (subQueries.length === 0) {
                        results = ms.search(q);
                        if (results.length === 0) {
                            results = ms.search(q, { combineWith: 'OR' });
                            if (results.length !== 0)
                                note = "none has all the words, showing those with any";
                        }
                    } else {
                        if (freeTokens.length !== 0)
                            subQueries.push(freeTokens.join(" "));
                        results = ms.search({combineWith: 'AND', queries: subQueries});
                    }
                    var nameSet = {};
                    var childMap = {};
                    var resultMap = {};
                    var topScore = {};  // top-level dataset -> best score of itself or a child
                    var strong = {};    // top-level datasets that match outside of an abstract
                    // the same split as the MiniSearch tokenizer, so "whole-brain-perturb" highlights each word
                    var terms = q.toLowerCase().split(/[\s\p{P}]+/u).filter(Boolean);
                    results.forEach(function(r) {
                        nameSet[r.name] = r.score;
                        resultMap[r.name] = r;
                        var top = r.parent || r.name;
                        if (r.parent) {
                            if (!childMap[r.parent]) childMap[r.parent] = [];
                            childMap[r.parent].push(r);
                        }
                        topScore[top] = Math.max(topScore[top] || 0, r.score);
                        Object.keys(r.match).forEach(function(term) {
                            if (r.match[term].some(function(field) { return field !== "abstract"; }))
                                strong[top] = true;
                        });
                    });
                    var weak = {};
                    Object.keys(topScore).forEach(function(name) {
                        if (!strong[name]) weak[name] = true;
                    });
                    // strong matches first, then abstract-only ones, each by score
                    var order = Object.keys(topScore).sort(function(a, b) {
                        if (!weak[a] !== !weak[b]) return weak[a] ? 1 : -1;
                        return topScore[b] - topScore[a];
                    });
                    applySearchResults(nameSet, childMap, resultMap, terms, {order: order, weak: weak, note: note});
                } else {
                    runLocalSearch(q);
                }
            });
        }

        // -- end inline functions

        gRunDatasetSearch = runSearch;
        var facetValues = null; // filled by getFacetValues()
        var facetLocks = {};    // pressed "Limit to:" buttons: facet value key -> facet value

        gOpenDataset = openDsInfo;
        var activeIdx = 0;
        var onlyInfo = false;

        datasetList = openDsInfo.datasets;

        if (datasetList===undefined)
            onlyInfo = true;

        var noteLines = [];

        // if this is a collection, not a dataset, change descriptive text in dialog
        if (datasetList && gOpenDataset.name!=="") {
            let dsCount = datasetList.length;
            title = 'Select one dataset from the collection "'+openDsInfo.shortLabel+'"';
            title = title.replace(/'/g, "&apos;");
            noteLines.push( "<p>The collection '"+openDsInfo.shortLabel+"' contains "+dsCount+" datasets. " +
                "Double-click or click 'Open' below.<br>To move between datasets later in the cell browser, " +
                "use the 'Collection' dropdown. </p>");

            changeUrl({"ds":openDsInfo.name.replace(/\//g, " ")}); // + is easier to type
        }

        let doFilters = false;
        let bodyParts = null;
        let diseases = null;
        let organisms = null;
        let projects = null;
        let lifeStages = null;
        let domains = null;
        let assays = null;
        let sources = null;

        if (openDsInfo.parents === undefined && openDsInfo.datasets !== undefined) {
            bodyParts = getDatasetAttrs(openDsInfo.datasets, "body_parts");
            diseases = getDatasetAttrs(openDsInfo.datasets, "diseases");
            organisms = getDatasetAttrs(openDsInfo.datasets, "organisms");
            projects = getDatasetAttrs(openDsInfo.datasets, "projects");
            lifeStages = getDatasetAttrs(openDsInfo.datasets, "life_stages");
            assays = getDatasetAttrs(openDsInfo.datasets, "assays");
            domains = getDatasetAttrs(openDsInfo.datasets, "domains");
            sources = getDatasetAttrs(openDsInfo.datasets, "sources");

            // mirror websites are not using the filters at all. So switch off the entire filter UI if they're not used
            if (bodyParts.length!==0 || diseases.length!==0 || organisms.length!==0 || projects.length!==0 || domains.length!==0 || lifeStages.length!==0 || sources.length!==0)
                doFilters = true;

            noteLines.push("<div style='margin-bottom:6px; display:flex; align-items:center; gap:8px'>" +
                "<input id='tpDatasetSearch' type='search' placeholder='Search datasets...' " +
                "style='width:250px; padding:4px 8px; font-size:13px; border:1px solid #ccc; border-radius:3px'>" +
                "<span id='tpDatasetCount' style='white-space:nowrap; color:#666; font-size:12px'></span>" +
                "</div>" +
                "<div id='tpSearchFacets' style='display:none; margin-bottom:6px; font-size:12px; color:#666'></div>");

            if (doFilters) {
                noteLines.push("<details id='tpFilterDetails' style='margin-bottom:6px'>" +
                    "<summary style='cursor:pointer; font-weight:bold; color:#444; padding:2px 0; list-style:none; display:flex; align-items:center'>" +
                    "<span class='tpFilterArrow' style='display:inline-block; margin-right:5px; font-size:10px'>&#9654;</span>Filters<span id='tpFilterNote' style='font-weight:normal; white-space:pre-wrap'></span></summary>" +
                    "<div style='display:grid; grid-template-columns:repeat(3,minmax(0,1fr)); gap:8px; padding-top:8px'>");

                buildFilter(noteLines, bodyParts, "Organ", "bp", "tpBodyCombo", "select organs...");
                buildFilter(noteLines, diseases, "Disease", "dis", "tpDisCombo", "select diseases...");
                buildFilter(noteLines, organisms, "Species", "org", "tpOrgCombo", "select species...");
                buildFilter(noteLines, projects, "Project", "proj", "tpProjCombo", "select project...");
                buildFilter(noteLines, lifeStages, "Life Stages", "stage", "tpStageCombo", "select stage...");
                buildFilter(noteLines, domains, "Scient. Domain", "dom", "tpDomCombo", "select domain...");
                buildFilter(noteLines, assays, "Assay", "assay", "tpAssayCombo", "select assay...");
                buildFilter(noteLines, sources, "Source DB", "source", "tpSourceCombo", "select db...");

                noteLines.push("</div></details>");
            }
        }

        // create links to the parents of the dataset
        if (openDsInfo && openDsInfo.parents && !onlyInfo) {

            noteLines.push("Go back to: " );
            // make the back links
            let backLinks = [];
            let allParents = [];
            let parents = openDsInfo.parents;
            for (let i=0; i<parents.length; i++) {
                let parentInfo = parents[i];
                let parName = parentInfo[0];

                let parLabel = parentInfo[1];
                let childName = null;
                if (i === parents.length-1)
                    childName = openDsInfo.name;
                else
                    childName = parents[i+1][0];

                allParents.push(parName);
                backLinks.push("<span class='tpBackLink link' data-open-dataset='"+allParents.join("/")+"' data-sel-dataset='"+childName+"'>"+parLabel+"</span>");
            }
            noteLines.push(backLinks.join("&nbsp;&gt;&nbsp;"));
        }

        if (onlyInfo)
            title = "Dataset Information";
        else {
            datasetList.unshift( {
                shortLabel:"Overview",
                name:openDsInfo.name,
                hasFiles:openDsInfo.hasFiles,
                body_parts:openDsInfo.body_parts || ["summary"],
                diseases:openDsInfo.diseases,
                organisms:openDsInfo.organisms,
                life_stages:openDsInfo.life_stages,
                domains:openDsInfo.domains,
                sources:openDsInfo.sources,
                assay:openDsInfo.assay,
                isSummary:true,
                abstract:openDsInfo.abstract
            });
        }

        // the full page, without scrollbars (window.innerWidth includes them)
        var winWidth = document.documentElement.clientWidth;
        var winHeight = document.documentElement.clientHeight;
        // the info pane floats right of the list: if it does not fit next to it, it wraps below the
        // list, out of view. So leave some room for the dialog's padding and the list's scrollbar.
        var tabsWidth = winWidth - leftPaneWidth - 80;
        listGroupHeight = winHeight - 100;

        var htmls = ["<div style='line-height: 1.1em'>"];
        htmls.push(noteLines.join(""));
        htmls.push("</div>");

        htmls.push("<div id='tpDatasetBrowser'>");

        if (onlyInfo) {
            leftPaneWidth = 0;
            htmls.push("<div></div>"); // keep structure of the page the same, skip the left pane
        } else {
            activeIdx = buildListPanel(datasetList, listGroupHeight, leftPaneWidth, htmls, selName);
            htmls.push("<div id='tpOpenDialogDatasetDesc' style='width:"+tabsWidth+"px; float:right; left: " + (leftPaneWidth + 10) + "px; margin-top: 1em; border: 0'>");
        }

        htmls.push("<div id='tpOpenDialogTabs' style='border: 0'>");
        htmls.push("<ul class='nav nav-tabs'>");
        htmls.push("<li class='active'><a class='tpDatasetTab' id='tabLink1' data-toggle='tab' href='#pane1'>Abstract</a></li>");
        htmls.push("<li><a class='tpDatasetTab' id='tabLink2' data-toggle='tab' href='#pane2'>Methods</a></li>");
        htmls.push("<li><a class='tpDatasetTab' id='tabLink3' data-toggle='tab' style='display:none' href='#pane3'>Data Download</a></li>");
        htmls.push("<li><a class='tpDatasetTab' id='tabLinkImg' data-toggle='tab' href='#paneImg'>Images</a></li>");
        htmls.push("</ul>");

        htmls.push("<div id='pane1' class='tpDatasetPane tab-pane'>");
        htmls.push("<p>Loading abstract...</p>");
        htmls.push("</div>");

        htmls.push("<div id='pane2' class='tpDatasetPane tab-pane'>");
        htmls.push("<p>Loading methods...</p>");
        htmls.push("</div>");

        htmls.push("<div id='pane3' class='tpDatasetPane tab-pane'>");
        htmls.push("<p>Loading download instructions...</p>");
        htmls.push("</div>");

        htmls.push("<div id='paneImg' class='tpDatasetPane tab-pane'>");
        htmls.push("<p>Loading image data...</p>");
        htmls.push("</div>");

        htmls.push("</div>"); // tpOpenDialogTabs

        htmls.push("</div>"); // tpOpenDialogDatasetDesc

        //htmls.push("<div id='tpSelectedId' data-selectedid='0'>"); // store the currently selected datasetId in the DOM
        htmls.push("</div>"); // tpDatasetBrowser

        var selDatasetIdx = 0;

        // at startup, only the root collection (or a collection from the URL) is loaded and there
        // is nothing behind the dialog: the user has to pick a dataset, so it cannot be closed
        var noDatasetLoaded = (db===null || !db.conf || !db.conf.metaFields);

        var buttons = [];
        if (!noDatasetLoaded) {
            var cancelLabel = "Cancel";
            if (onlyInfo)
                cancelLabel = "Close";
            buttons.push( {
                text: cancelLabel,
                click: function() {
                    $( this ).dialog( "close" );
                    if (openDsInfo.isCollection)
                        openDatasetDialog(openDsInfo, null); // show top-level dialog
                }
            });
        }

        $(".ui-dialog-content").dialog("close"); // close the last dialog box

        showDialogBox(htmls, title, {width: winWidth, height:winHeight, buttons: buttons, noClose: noDatasetLoaded});
        // the back button handler needs to know which collection the dialog shows
        if (!onlyInfo)
            $("#tpDialog").attr("data-coll", openDsInfo.name);

        // the dialog's padding and border come on top of the width, remove them so it fits the window
        var dlgWidthExtra = $("#tpDialog").closest(".ui-dialog").outerWidth() - winWidth;
        if (dlgWidthExtra > 0)
            $("#tpDialog").dialog("option", "width", winWidth - dlgWidthExtra);

        $("#tpOpenDialogTabs").tabs();

        // little helper function
        function activateFilterCombo(valList, comboId) {
            if (valList) {
                activateCombobox(comboId, 200);
                $("#"+comboId).change( onFilterChange );
            }
        }

        if (doFilters) {
            activateFilterCombo(bodyParts, "tpBodyCombo");
            activateFilterCombo(diseases, "tpDisCombo");
            activateFilterCombo(organisms, "tpOrgCombo");
            activateFilterCombo(projects, "tpProjCombo");
            activateFilterCombo(lifeStages, "tpStageCombo");
            activateFilterCombo(domains, "tpDomCombo");
            activateFilterCombo(assays, "tpAssayCombo");
            activateFilterCombo(sources, "tpSourceCombo");
            $('#tpFilterDetails').on('toggle', function() {
                $(this).find('.tpFilterArrow').css('transform', this.open ? 'rotate(90deg)' : '');
            });
        }

        var searchTimer = null;
        $("#tpDatasetSearch").on("input", function() {
            var q = $(this).val().trim();
            clearTimeout(searchTimer);
            if (q === "") {
                clearSearchDom();
                setListOrder(null);
                facetLocks = {};
                $("#tpSearchFacets").empty().hide();
                filterDatasetsDom();
                return;
            }
            searchTimer = setTimeout(function() { runSearch(q); }, 200);
        });

        $('.tpBackLink').click( function(ev) {
            let openDatasetName = $(ev.target).attr('data-open-dataset');
            let selDatasetName = $(ev.target).attr('data-sel-dataset');
            loadCollectionInfo(openDatasetName, function(newCollInfo) {
                openDatasetDialog(newCollInfo, selDatasetName);
            });
            changeUrl({"ds":openDatasetName.replace(/\//g, " ")});
        });

        var focused = document.activeElement;
        var scroller = $("#tpDatasetList").overlayScrollbars({ });
        $(focused).focus();


        $("#tabLink1").tab("show");

        if (activeIdx!==null && !onlyInfo) {
            if (activeIdx!==0)
                scroller.scroll($("#tpDatasetButton_"+activeIdx)); // scroll left pane to current button
            $("tpDatasetButton_"+activeIdx).addClass("active");
        }

        if (getVarSafe("ds")===undefined) // only filter on the top level
            filterDatasetsDom();
        connectOpenPane(selDatasetIdx, datasetList);
        // finally, activate the default pane and load its html
        openDatasetLoadPane(openDsInfo, openTab);
    }

    function onHideSelClick(ev) {
        /* hide all selected cells */
        renderer.selectHide();
        renderer.drawDots();
        updateSelectionButtons();
    }

    function onOnlySelClick(ev) {
        /* show only selected, hide all unselected cells */
        renderer.selectOnlyShow();
        renderer.drawDots();
        updateSelectionButtons();
    }

    function onShowAllClick(ev) {
        /* show all cells, hidden or not. Do not touch the selection. */
        renderer.unhideAll();
        renderer.drawDots();
        $("#tpShowAll").hide();
        if (!renderer.hasSelected()) $("#tpSelBar").hide();
        updateCellCount();
    }

    function updateCellCount() {
        /* update the cell count display below the UMAP */
        var el = getById("tpCellCount");
        if (!el || !renderer) return;
        var visCount   = renderer.getVisibleCount();
        var totalCount = renderer.getCount();
        var selCount   = renderer.getSelection().length;
        var parts = [];
        if (visCount < totalCount)
            parts.push(prettyNumber(visCount) + " of " + prettyNumber(totalCount) + " " + gSampleDesc + "s shown");
        else
            parts.push(prettyNumber(totalCount) + " " + gSampleDesc + "s");
        if (selCount > 0) {
            var pct = totalCount > 0 ? Math.round(selCount / totalCount * 100) : 0;
            parts.push(prettyNumber(selCount) + " selected (" + pct + "%)");
        }
        el.textContent = parts.join(" | ");
    }

    function updateSelectionButtons() {
        /* remove the selection buttons if that's possible */
        let visCount = renderer.getVisibleCount();
        let totalCount = renderer.getCount();
        let hiddenCount = totalCount - visCount;

        if (hiddenCount===0)
            $("#tpShowAll").hide();
        else
            $("#tpShowAll").show();

        if (renderer.hasSelected()) {
            $(".tpSelectButton").show();
            $("#tpSelBar").show();
        } else {
            $(".tpSelectButton").hide();
            if (hiddenCount === 0) $("#tpSelBar").hide();
        }
        updateCellCount();
    }

    function buildSelectActions() {
        /* add floating selection-action bar above canvas with hide/show buttons */
        if (getById("tpHideSel")!==null)
            return;

        const bar = document.createElement('div');
        bar.id = 'tpSelBar';
        bar.style.display = 'none';
        bar.innerHTML =
            '<button title="Hide selected cells" id="tpHideSel" type="button" class="gradientBackground ui-button ui-widget ui-corner-all tpSelectButton" data-placement="bottom">Hide selected</button>' +
            '<button title="Hide all unselected cells" id="tpOnlySel" type="button" class="gradientBackground ui-button ui-widget ui-corner-all tpSelectButton" data-placement="bottom">Only show selected</button>' +
            '<button title="Give the selected cells a name, saved as a custom annotation field (same as Edit &gt; Name selection)" id="tpAnnotSel" type="button" class="gradientBackground ui-button ui-widget ui-corner-all tpSelectButton" data-placement="bottom">Annotate selected</button>' +
            '<button title="Show all cells that were hidden before" id="tpShowAll" type="button" class="gradientBackground ui-button ui-widget ui-corner-all" data-placement="bottom">Show all</button>';
        document.body.appendChild(bar);
        // Position bar centered over the canvas, just below the toolbar
        const toolBarRect = getById('tpToolBar').getBoundingClientRect();
        const canvLeft = metaBarWidth + metaBarMargin;
        const canvRight = window.innerWidth - legendBarWidth;
        bar.style.top = (toolBarRect.bottom + 6) + 'px';
        bar.style.left = Math.round((canvLeft + canvRight) / 2) + 'px';
        bar.style.transform = 'translateX(-50%)';
        getById('tpHideSel').addEventListener('click', onHideSelClick);
        getById('tpOnlySel').addEventListener('click', onOnlySelClick);
        getById('tpAnnotSel').addEventListener('click', onSelectNameClick);
        getById('tpShowAll').addEventListener('click', onShowAllClick);
    }

    function onSelChange(selection) {
    /* called each time when the selection has been changed */
        var cellIds = selection.toArray();
        $("#tpSetBackground").parent("li").removeClass("disabled");

        updateSelectionButtons();
        if (cellIds.length===0 || cellIds===null) {
            clearMetaAndGene();
            clearSelectionState();
            $("#tpSetBackground").parent("li").addClass("disabled");
            //clearSelectActions();
        } else if (cellIds.length===1) {
            $("#tpHoverHint").hide();
            $("#tpSelectHint").show();
            var cellId = cellIds[0];
            var cellCountBelow = cellIds.length-1;
            updateMetaBarCustomFields(cellId);
            db.loadMetaForCell(cellId, function(ci) {
                updateMetaBarOneCell(ci, cellCountBelow);
            }, onProgress);
        } else {
            $("#tpHoverHint").hide();
            $("#tpSelectHint").show();
            updateMetaBarManyCells(cellIds);
        }

        updateGeneTableColors(cellIds);
        if ("geneSym" in gLegend)
            buildViolinPlot();

        //var cols = renderer.col.arr;
        //var selectedLegends = {};
        //for (var i = 0; i < gLegend.rows.length; i++) {
            //selectedLegends[i] = 0;
        //}
        //selection.forEach(function(cellId) {
            //selectedLegends[cols[cellId]]++;
        //});
        //for (var i = 0; i < gLegend.rows.length; i++) {
            //if (selectedLegends[i] == gLegend.rows[i].count) {
                //$("#tpLegendCheckbox_" + i).prop("checked", true);
            //} else {
                ////$("#tpLegendCheckbox_" + i).prop("checked", false);
            //}
        //}
        //updateLegendGrandCheckbox();

        if (renderer.dragMode === "clusterSelect") {
            var cols = renderer.col.arr;
            var selectedColIndices = new Set();
            selection.forEach(function(cellId) { selectedColIndices.add(cols[cellId]); });
            var cbEls = document.getElementsByClassName("tpLegendCheckbox");
            for (var i = 0; i < cbEls.length; i++) {
                var cbEl = cbEls[i];
                var valIdx = parseInt(cbEl.getAttribute("data-value-index"));
                var isChecked = cellIds.length > 0 && selectedColIndices.has(valIdx);
                cbEl.checked = isChecked;
                gLegend.rows[i].isChecked = isChecked;
            }
        }
    }

    function onRadiusAlphaChange(radius, alpha) {
        /* user changed alpha or radius value */
        getById("tpSizeInput").value = radius;
        getById("tpAlphaInput").value = 8-alpha;
    }

    function onSliderChange(valIdx, x, y) {
        /* user moves the quickflip slider */
        let metaName = db.conf.activeColorField;
        let metaInfo = db.findMetaInfo(metaName)
        showTooltip(x, y, metaInfo.ui.shortLabels[valIdx]);
        legendHighlightRow(valIdx, true);
    }

    function onSaveAsClick() {
    /* File - Save Image as ... */
        var canvas = renderer.getImageCanvas();
        canvas.toBlob(function(blob) { saveAs( blob , "cellBrowser.png"); } , "image/png");
    }

    function onSaveAsSvgClick() {
    /* File - Save Image as vector ... */
        renderer.drawDots("svg")
        renderer.svgLabelWidth = 300;
        renderer.drawLegendSvg(gLegend)
        var lines = renderer.getSvgText()
        var blob = new Blob(lines, {type:"image/svg+xml"});
        window.saveAs( blob , "cellBrowser.svg");
        renderer.drawDots()
    }

    function onSelectAllClick() {
    /* Edit - select all visible*/
        clearSelectionState();
        renderer.selectClear();
        renderer.selectVisible();
        renderer.drawDots();
    }

    function clearSelectionAndDraw() {
        /* do everything needed to clear the selection */
        // clear checkboxes and colored highlight
        clearSelectionState();
        renderer.selectClear();
        renderer.drawDots();
    }

    function onSelectNoneClick() {
    /* Edit - Select None */
        clearSelectionAndDraw();
    }

    function onSelectInvertClick() {
    /* Edit - Invert selection */
        clearSelectionState();
        renderer.selectInvert();
        renderer.drawDots();
    }

    function buildOneComboboxRow(htmls, comboWidth, rowIdx, queryExpr) {
        /* create one row of combobox elements in the select dialog */
        htmls.push('<div class="tpSelectRow" id="tpSelectRow_'+rowIdx+'">');
        // or &#x274e; ?
        htmls.push('<span style="cursor: default; font-size:1.2em" id="tpSelectRemove_'+rowIdx+'">&#xd7;</span>&nbsp;'); // unicode: mult sign
        htmls.push('<select name="type" id="tpSelectType_'+rowIdx+'">');
        htmls.push('<option value="meta">Cell annotation field</option><option value="expr">Expression of gene </option>');
        htmls.push('</select>');

        buildMetaFieldCombo(htmls, "tpSelectMetaComboBox_"+rowIdx, "tpSelectMetaCombo_"+rowIdx, 0);

        var id = "tpSelectGeneCombo_"+rowIdx;
        htmls.push('<select style="width:'+comboWidth+'px" id="'+id+'" placeholder="gene search..." class="tpCombo">');
        htmls.push('</select>');

        htmls.push('<select name="operator" id="tpSelectOperator_'+rowIdx+'">');
        htmls.push('<option value="eq" selected>is equal to</option>');
        htmls.push('<option value="neq" selected>is not equal to</option>');
        htmls.push('<option value="gt">is greater than</option>');
        htmls.push('<option value="lt">is less than</option>');
        htmls.push('</select>');

        htmls.push('<input id="tpSelectValue_'+rowIdx+'" type="text" name="exprValue">');
        htmls.push('</input>');

        htmls.push('<select style="max-width: 300px" id="tpSelectMetaValueEnum_'+rowIdx+'" name="metaValue">');
        htmls.push('</select>');
        htmls.push('</div>'); // tpSelectRow_<rowIdx>

        htmls.push('<p>');
    }

    function chosenSetValue(elId, value) {
        //var el = getById(elId);
        //el.value = ("tpMetaVal_"+fieldIdx);
        //el.trigger('chosen:updated'); // update the meta dropdown
        // looks like this needs jquery
        $('#'+elId).val(value).trigger('chosen:updated'); // somehow chosen needs this?
    }

    function findCellsUpdateMetaCombo(rowIdx, fieldIdx) {
        /* given the row and the ID name of the field, setup the combo box row */
        var metaInfo = db.getMetaFields()[fieldIdx];
        var valCounts = metaInfo.valCounts;
        var shortLabels = metaInfo.ui.shortLabels;
        //$('#tpSelectMetaCombo_'+rowIdx).val("tpMetaVal_"+fieldIdx).trigger('chosen:updated'); // update the meta dropdown
        chosenSetValue('tpSelectMetaCombo_'+rowIdx, "tpMetaVal_"+fieldIdx);

        if (valCounts===undefined) {
            // this is a numeric field
            $('#tpSelectValue_'+rowIdx).val("");
            $('#tpSelectValue_'+rowIdx).show();
            $('#tpSelectMetaValueEnum_'+rowIdx).hide();
        } else {
            // it's an enum field
            $('#tpSelectValue_'+rowIdx).hide();
            $('#tpSelectMetaValueEnum_'+rowIdx).empty();
            
            // sort values by label, but keep track of original index
            var sorted = shortLabels.map((label, i) => ({label, idx: i}));
            sorted.sort((a, b) => a.label.localeCompare(b.label, undefined, {numeric: true}));

            for (var i = 0; i < sorted.length; i++) {
                var valIndex = sorted[i].idx;
                var valLabel = sorted[i].label;
                $('#tpSelectMetaValueEnum_'+rowIdx).append("<option value='"+valIndex+"'>"+valLabel+"</option>");
            }

            $('#tpSelectMetaValueEnum_'+rowIdx).show();
        }
    }

    function findCellsUpdateRowType(rowIdx, rowType) {
        if (rowType === "meta") {
            $("#tpSelectType_"+rowIdx).val("meta");
            $("#tpSelectGeneCombo_"+rowIdx).next().hide();
            $("#tpSelectValue_"+rowIdx).hide();
            $("#tpSelectMetaComboBox_"+rowIdx).show();
            $("#tpSelectMetaValueEnum_"+rowIdx).show();
        } else {
            $("#tpSelectType_"+rowIdx).val("expr");
            $("#tpSelectGeneCombo_"+rowIdx).next().show();
            $("#tpSelectValue_"+rowIdx).show();
            $("#tpSelectMetaComboBox_"+rowIdx).hide();
            $("#tpSelectMetaValueEnum_"+rowIdx).hide();
        }
    }

    function connectOneComboboxRow(comboWidth, rowIdx, query) {
        /* Filter dialog. Call the jquery inits and setup the change listeners for a combobox row */
        /* Yes, a UI framework, like react or angular, would be very helpful here */

        // first of all: check if the meta name actually exists in this dataset still
        let metaInfo = null;
        var metaName = query["m"];
        if (metaName!==undefined) {
            metaInfo = db.findMetaInfo(metaName);
            if (metaInfo===null)
                return;
        }

        // auto-suggest for gene searches
        $('#tpSelectGeneCombo_'+rowIdx).selectize({
                "labelField" : 'text',
                "valueField" : 'id',
                "searchField" : 'text',
                "load" : comboLoadGene,
       });
        activateCombobox("tpSelectMetaCombo_"+rowIdx, comboWidth);

        $('#tpSelectRemove_'+rowIdx).click( function(ev) {
            //if(DEBUG) console.log(ev);
            var rowToDel = (this.id).split("_")[1];
            $("#tpSelectRow_"+rowToDel).remove();
        });

        //$("#tpSelectGeneCombo_"+rowIdx).next().hide();
        //$("#tpSelectValue_"+rowIdx).hide();


        var rowType = "gene";
        var op = getQueryOp(query);
        if (metaName===undefined) {
            // this is a gene query
            findCellsUpdateRowType(rowIdx, rowType);
            selectizeSetValue("tpSelectGeneCombo_"+rowIdx, query["g"]);
            $("#tpSelectValue_"+rowIdx).val(query[op]);
        } else {
            // it's a meta query
            rowType = "meta";
            findCellsUpdateRowType(rowIdx, rowType);
            findCellsUpdateMetaCombo(rowIdx, metaInfo.index);
            if (metaInfo.valCounts !== undefined) {
                // enum field: restore selected option
                var enumIdx = findMetaValIndex(metaInfo, query[op]);
                $("#tpSelectMetaValueEnum_"+rowIdx).val(enumIdx);
            } else {
                // numeric field: restore value in text input
                $('#tpSelectValue_'+rowIdx).val(query[op]);
            }
        }
        $("#tpSelectOperator_"+rowIdx).val(op);

        $('#tpSelectMetaCombo_'+rowIdx).change(function(ev) {
            // when the user changes the meta field, update the list of meta field values in the dropdown
            var selVal = this.value;
            var fieldIdx = parseInt(selVal.split("_")[1]);
            findCellsUpdateMetaCombo(rowIdx, fieldIdx);
        });

        $('#tpSelectType_'+rowIdx).change(function(ev) {
            // when the user changes the gene expression / meta dropdown, hide/show the
            // respective other dropdowns
            var rowType = this.value;
            findCellsUpdateRowType(rowIdx, rowType);
        });
    }

    function readSelectForm() {
        /* convert the current state of the dialog box to a short string and return it */
        // example: [{"g":"PITX2", "gt":0.05}, {"m":"Cluster", "eq":"cluster 2"}]
        // XX TODO: non-enum meta data fields ???
        var queries = [];

        var rowCount = $(".tpSelectRow").length;
        for (var rowIdx=0;  rowIdx<rowCount; rowIdx++) {
            var query = {};
            var op = $('#tpSelectOperator_'+rowIdx).val();

            var queryType = $('#tpSelectType_'+rowIdx).val();
            if (queryType==="expr") {
                var gene = $('#tpSelectGeneCombo_'+rowIdx).val();
                var val = $('#tpSelectValue_'+rowIdx).val();
                query["g"] = gene;
                query[op] = val;
            }
            else {
                var metaValTag = $('#tpSelectMetaCombo_'+rowIdx).val();
                if (metaValTag===undefined)
                    continue; // if the user deleted a row
                var metaIdx = parseInt(metaValTag.split("_")[1]);
                var metaInfo = db.conf.metaFields[metaIdx];
                var metaName = metaInfo.name;
                query["m"] = metaName;

                var opVal = null;
                var selOp = null;
                if (metaInfo.type==="enum") {
                    let selVal = $('#tpSelectMetaValueEnum_'+rowIdx).val();
                    var valIdx = parseInt(selVal);
                    opVal = db.conf.metaFields[metaIdx].valCounts[valIdx][0];
                } else {
                    let selVal = $('#tpSelectValue_'+rowIdx).val();
                    opVal = parseFloat(selVal);
                }

                query[op] = opVal;
            }
            queries.push(query);
        }
        return queries;
    }

    function greaterThan(x, y) { return (x>y); }
    function lessThan(x, y) { return (x<y); }
    function equals(x, y) { return (x===y); }
    function notequals(x, y) { return (x!==y); }

    function getQueryOp(query) {
        if ("eq" in query) return "eq";
        if ("neq" in query) return "neq";
        if ("gt" in query) return "gt";
        if ("lt" in query) return "lt";
    }

    function makeFuncAndVal(query) {
        /* return a comparator function and the value given a query object */
        var compFunc = equals;
        var val = query["eq"];

        if ("lt" in query) {
            compFunc = lessThan;
            val = query["lt"];
        }
        if ("gt" in query) {
            compFunc = greaterThan;
            val = query["gt"];
        }
        if ("neq" in query) {
            compFunc = notequals;
            val = query["neq"];
        }

        return [compFunc, val];
    }

    function searchArrayForFuncAndVal(arr, funcAndVal) {
        /* given an array and function and a value, return an array with the indices the matching array elements */
        var compFunc = funcAndVal[0];
        var compVal  = funcAndVal[1];
        var selCells = [];
        for (var i=0; i<arr.length; i++) {
            if (compFunc(arr[i], compVal))
                selCells.push(i);
        }
        return selCells;
    }

    function findCellsMatchingQueryList(queries, onDone) {
        /* given a list of dicts, return the identifiers of the matching cells */
        /* example: [{"g":"PITX2", "gt":0.05}, {"m":"Cluster", "eq":"cluster 2"}] */

        var doneQueries = 0;
        var queryResults = [];

        function allQueriesDone() {
            // XX this could use a promise framework
            if (queryResults.length===1)
                onDone(queryResults[0]);
            else
                onDone(intersectArrays(queryResults));
        }

        function gotGeneVec(exprArr, sym, desc, funcVal) {
            funcVal[1] = Number(funcVal[1]); // for gene queries, must be a number, not string
            var selCells = searchArrayForFuncAndVal(exprArr, funcVal);
            queryResults.push(selCells);
            doneQueries++;
            if (doneQueries===queries.length)
                allQueriesDone();
        }

        function gotMetaArr(metaArr, metaInfo, funcVal) {
            /* filter meta data array with funcVal = function + value  */
            if (metaInfo.origVals)
                metaArr = metaInfo.origVals; // numerical meta fields have the original numbers stored
            var selCells = searchArrayForFuncAndVal(metaArr, funcVal);
            queryResults.push(selCells);
            doneQueries++;
            if (doneQueries===queries.length)
                allQueriesDone();
        }

        var selCells = [];
        for (var i=0; i < queries.length; i++) {
            var query = queries[i];
            var funcVal = makeFuncAndVal(query); // [0] = function to compare, [1] = value for comparison
            if ("g" in query) {
                db.loadExprVec(query.g, gotGeneVec, null, funcVal);
            }
            else {
                var fieldName = query.m;
                var fieldIdx = cbUtil.findIdxWhereEq(db.conf.metaFields, "name", fieldName);
                var findVal = funcVal[1];

                var metaInfo = db.getMetaFields()[fieldIdx];
                if (metaInfo.type==="enum")
                    findVal = findMetaValIndex(metaInfo, findVal);

                let searchDesc = [funcVal[0], findVal];

                if (metaInfo.origVals)
                    // for numeric fields, the raw data is already in memory
                    gotMetaArr(metaInfo.origVals, metaInfo, searchDesc)
                else
                    // other fields may not be loaded yet
                    db.loadMetaVec(metaInfo, gotMetaArr, null, searchDesc, db.conf.binStrategy);
            }
        }
    }

    function makeSampleQuery() {
        /* find first enum meta field and return a query for its name and its first value */
        var metaFieldInfo = db.conf.metaFields;
        for (var i = 0; i < metaFieldInfo.length; i++) {
            var field = metaFieldInfo[i];
            if (field.type!=="enum")
                continue;
            var fieldName = field.name;
            var val1 = field.valCounts[0][0];
            return {"m":fieldName, "eq":val1};
        }
    }

    function addEmptyAnnotField(fieldLabel) {
        /* create a custom annotation field where all cells are "No annotation", return its metaInfo */
        let cellCount = db.conf.sampleCount;
        var metaInfo = {
            name: generateCustomFieldName(),
            label: fieldLabel,
            type: "enum",
            arr : Array.from(new Uint8Array(cellCount)), // cannot JSON-serialize Typed Arrays
            ui : {
                shortLabels : ["No annotation"]
            },
            valCounts : [ ["No annotation", cellCount]]
        };
        db.addCustomMetaField(metaInfo);
        rebuildMetaPanel();
        activateTab("meta");
        return metaInfo;
    }

    function addNewAnnotation(fieldLabel, newMetaValue, cellIds) {
        var metaInfo = findCustomFieldByLabel(fieldLabel);
        if (!metaInfo)
            metaInfo = addEmptyAnnotField(fieldLabel);

        metaInfo.ui.shortLabels.push( newMetaValue );
        let newValIdx = metaInfo.valCounts.length;
        metaInfo.valCounts.push( [newMetaValue, cellIds.length]);
        let noAnnotCount = metaInfo.valCounts[0][1];
        metaInfo.valCounts[0][1] = noAnnotCount - cellIds.length;

        let arr = metaInfo.arr;
        for (let i=0; i<cellIds.length; i++)
            arr[cellIds[i]] = newValIdx;
        db.metaHist[metaInfo.name] = makeFieldHistogram(metaInfo, cellIds, arr);
        updateMetaBarManyCells(cellIds);
        saveCustomFieldsToStorage();
        return metaInfo.name;
    }

    function onSelectNameClick(preselectNew) {
        /* Edit > Name selection. preselectNew===true: choose "New field..." in the field dropdown */
        if (renderer.getSelection().length === 0) {
            alert("No "+gSampleDesc+"s are selected. Please select "+gSampleDesc+"s before annotating.");
            return;
        }
        let title = "Annotate selected "+gSampleDesc+"s";
        let htmls = [];
        htmls.push('<p>There are '+renderer.getSelection().length+' '+gSampleDesc+' in the current selection.</p>');

        // the field: one of the existing custom fields, or a new one. Without any custom fields yet, a new one.
        var existingLabels = getCustomFields().map(function(f) { return f.label; });
        var isNew = (preselectNew===true || existingLabels.length===0);
        htmls.push('<p><b>Annotation field</b>:<br>');
        htmls.push('<select class="tpDialogInput" id="tpFieldSel">');
        existingLabels.forEach(function(lbl, i) {
            var selStr = (!isNew && i===0) ? " selected" : "";
            htmls.push('<option value="'+htmlEscape(lbl)+'"'+selStr+'>'+htmlEscape(lbl)+'</option>');
        });
        htmls.push('<option value="" id="tpFieldSelNew"'+(isNew ? " selected" : "")+'>New field...</option>');
        htmls.push('</select>');
        var newName = (existingLabels.indexOf("My custom annotations")===-1) ? "My custom annotations" : "";
        htmls.push('<span id="tpFieldNewBox"'+(isNew ? '' : ' style="display:none"')+'>');
        htmls.push(' Name of the new field: <input class="tpDialogInput" id="tpFieldLabel" type="text" value="'+newName+'">');
        htmls.push('</span></p>');
        htmls.push('<p><b>Annotate selected cells as:</b><br>');
        htmls.push('<input class="tpDialogInput" id="tpMetaVal" type="text"></p>');

        var dlgHeight = 400;
        var dlgWidth = 800;
        var buttons = [
        {text:"Manage Custom Annotations...", click: function() {
                $( this ).dialog( "close" );
                onCustomAnnotationsManagerClick();
            }
        },
        {text:"OK", click: function() {
                let fieldLabel = $('#tpFieldSel').val();
                if (fieldLabel==="") { // "New field..."
                    fieldLabel = $('#tpFieldLabel').val().trim();
                    if (fieldLabel==="") {
                        alert("Please enter a name for the new annotation field.");
                        $('#tpFieldLabel').focus();
                        return;
                    }
                }
                let newMetaValue = $("#tpMetaVal").val();
                if (newMetaValue==="")
                    return;
                var fieldName = addNewAnnotation(fieldLabel, newMetaValue, renderer.getSelection());
                $( this ).dialog( "close" );
                colorByMetaField(fieldName);
            }
        }];
        showDialogBox(htmls, title, {showClose:true, height:dlgHeight, width:dlgWidth, buttons:buttons});
        $('#tpFieldSel').on("change", function() {
            var isNewField = ($(this).val()==="");
            $('#tpFieldNewBox').toggle(isNewField);
            if (isNewField)
                $('#tpFieldLabel').focus().select();
        });
        if (isNew && newName==="")
            $("#tpFieldLabel").focus();
        else
            $("#tpMetaVal").focus();
        return true;
    }

    function onBackgroudSetClick() {
// Tools -> Set cells as background
        if ($("#tpSetBackground").parent("li").hasClass("disabled")) {
            return;
        }

        background = renderer.getSelection();
        $("#tpResetBackground").parent("li").removeClass("disabled");
        if ("geneSym" in gLegend)
            buildViolinPlot();
    }

    function onBackgroudResetClick() {
// Tools -> Reset background cells
        background = null;
        $("#tpResetBackground").parent("li").addClass("disabled");
        if ("geneSym" in gLegend)
            buildViolinPlot();
    }

    function saveQueryList(queryList) {
        var queryStr = JSURL.stringify(queryList);
        changeUrl({'select':queryStr});
        localStorage.setItem(db.name+"|select", queryStr);
    }

    function selectByQueryList(queryList) {
        /* select cells defined by query list, save to local storage and URL and redraw */
            findCellsMatchingQueryList(queryList, function(cellIds) {
                if (cellIds.length===0) {
                    alert("No matching "+gSampleDesc+"s.");
                } else {
                    renderer.selectSet(cellIds);
                    saveQueryList(queryList);
                }
            });
    }

    function onFindCellsClick() {
    /* Edit - Find cells */

        var dlgHeight = 400;
        var dlgWidth = 800;
        var buttons =
        [
            //{
                //text:"Cancel",
                //click:function() {
                    //// save state even if user presses cancel  - good idea?
                    //var queryStr = JSURL.stringify(queryList);
                    //var queryList = readSelectForm();
                    //localStorage.setItem(db.name+"|select", queryStr);
                    //$(this).dialog("close");
                //}
            //},
            {
                text:"OK",
                click: function() {
                    var queryList = readSelectForm();
                    selectByQueryList(queryList);
                    $("#tpDialog").dialog("close");
                    renderer.drawDots();
                }
            }
        ];

        var htmls = [];

        // build from current query or create a sample query
        var queries = [];
        var queryStr = getVar("select");

        if (queryStr===undefined)
            queryStr = localStorage.getItem(db.name+"|select");

        if (queryStr===undefined || queryStr===null)
            queries = [makeSampleQuery()];
        else {
            queries = JSURL.parse(queryStr);
        }

        var comboWidth = 250;

        var query;
        for (var i=0; i < queries.length; i++) {
            query = queries[i];
            buildOneComboboxRow(htmls, comboWidth, i, query);
        }

        htmls.push("<div id='tpSelectAddRowLink' class='link'>Add another search criterion - cells must match both conditions</div>");

        showDialogBox(htmls, "Find cells based on annotation or gene expression", {showClose:true, height:dlgHeight, width:dlgWidth, buttons:buttons});


        for (i=0; i < queries.length; i++) {
            query = queries[i];
            connectOneComboboxRow(comboWidth, i, query);
        }

        var rowIdx = queries.length+1;
        $('#tpSelectAddRowLink').click( function(ev) {
            var htmls = [];
            var rowIdx = $(".tpSelectRow").length;
            var newRowQuery = makeSampleQuery();
            buildOneComboboxRow(htmls, comboWidth, rowIdx, newRowQuery);
            $(htmls.join("")).insertBefore("#tpSelectAddRowLink");
            connectOneComboboxRow(comboWidth, rowIdx, newRowQuery);
        });
    }

    function onMarkClick() {
        /* Edit - mark selection (with arrows) */
        if (gCurrentDataset.markedCellIds===undefined)
            gCurrentDataset.markedCellIds = {};

        var markedIds = gCurrentDataset.markedCellIds;

        var selIds = keys(gSelCellIds);
        if (selIds.length>100) {
            warn("You cannot mark more than 100 "+gSampleDesc+"s");
            return;
        }

        for (var i = 0; i < selIds.length; i++) {
            var selId = selIds[i];
            markedIds[selId] = true;
        }

        plotDots();
        renderer.render(stage);
    }

    function onMarkClearClick() {
        gCurrentDataset.markedCellIds = {};
        plotDots();
        renderer.render(stage);
    }

    function cartSave(db) {
        /* save db.cart dataset long-term changes that may be shared with others, like colors, labels, annotations, etc
         * For now, save to localStorage and also to the URL. */

        var datasetName = db.name;
        var data = db.cart;
        var key = "cart";

        var fullKey = datasetName+"###"+key;
        var jsonStr = JSON.stringify(data);
        var comprStr = LZString.compress(jsonStr);
        var uriStr = LZString.compressToEncodedURIComponent(jsonStr);
        localStorage.setItem(fullKey, comprStr);
        var urlData = {};
        if (isEmpty(data))
            uriStr = null;
        urlData[key] = uriStr;
        changeUrl(urlData);
        if(DEBUG) console.log("Saving state: ", data);
    }

    function createMetaUiFields(db) {
        /* This function changes db.metaFields[fieldName],
         * it adds: .ui.shortLabels, .ui.longLabels, ui.palette and .ui.colors;
         * ui info fields hold the final data as shown in the ui, they're calculated when the cart is loaded.
         * apply changes like labels/color/etc stored the userMeta object to db.conf.metaFields.
         * Potentially clean up the changes and recreate the cart object.
         * Currently, this only does something for enum fields.
         * */

        if (db.cart===undefined)
            db.cart = {};
        var userMeta = db.cart;
        if (userMeta===null)
            alert("the 'cart' argument in the URL is invalid. Please remove cart=xxxx from the URL and reload");
        var metaFields = db.conf.metaFields;

        for (var metaIdx = 0; metaIdx < metaFields.length; metaIdx++) {
            var metaInfo = metaFields[metaIdx];
            var fieldChanges = userMeta[metaInfo.name] || {};

            if (metaInfo.type!=="enum") {
                metaInfo.ui = {};
                continue;
            }

            // create shortLabels
            var shortLabels = null;
            var oldCounts = metaInfo.valCounts;
            if (oldCounts) {
                shortLabels = [];
                for (var i = 0; i < oldCounts.length; i++)
                    shortLabels.push(oldCounts[i][0]);
                var newLabels = fieldChanges.shortLabels;
                shortLabels = copyNonEmpty(newLabels, shortLabels);
            }

            // create the long labels
            var longLabels = [];
            if ("longLabels" in metaInfo)
                longLabels = cloneArray(metaInfo.longLabels);
            else
                longLabels = cloneArray(shortLabels);
            longLabels = copyNonEmpty(fieldChanges.longLabels, longLabels);

            // create the colors: configured colors override default colors and cart overrides those
            var colors = makeColorPalette(cDefQualPalette, metaInfo.valCounts.length);
            if ("colors" in metaInfo)
                copyNonNull(metaInfo.colors, colors);
            var newColors = fieldChanges.colors;
            colors = copyNonEmpty(newColors, colors);

            var ui = {};
            ui.colors = newColors;
            ui.longLabels = longLabels;
            ui.shortLabels = shortLabels;
            metaInfo.ui = ui;
        }

        //var delFields = [];
        //var delAttrs = [];
        //if (metaInfo===null) { // field does not exist anymore
            //delFields.push(fieldName);
            //continue;
        //}

        // remove all fields and attributes that were found to be invalid in the current state
        // so we don't accumulate crap
        //var cleanedFields = [];
        //for (var i = 0; i < delAttrs.length; i++) {
            //var fieldName = delAttrs[i][0];
            //var attrName = delAttrs[i][1];
            //delete userMeta[fieldName][attrName];
            //cleanedFields.push(fieldName);
        //}

        //for (var i = 0; i < delFields.length; i++) {
            //var fieldName = delFields[i];
            //delete userMeta[fieldName];
            //cleanedFields.push(fieldName);
        //}
        //if (delAttrs.length!==0)
            //warn("You had previously changed labels or colors or annotations but the dataset has been updated since then. "+
                //"As a result, your annotations had to be removed. This concerned the following annotation fields: "+
                //cleanedFields.join(", "));
    }

    function cartFieldArrayUpdate(db, metaInfo, key, pos, val) {
        /* write val into db.cart[fieldName][key][pos], save the dataset cart and apply it.
         * db.cart[fieldName][key] is an array of arrLen
         * */
        var cart = db.cart;
        var fieldName = metaInfo.name;
        var arrLen = metaInfo.valCounts.length;

        if (!(fieldName in cart))
            cart[fieldName] = {};

        // init array
        if (!(key in cart[fieldName])) {
            var emptyArr = [];
            for (var i=0; i<arrLen; i++)
                emptyArr.push("");
            cart[fieldName][key] = emptyArr;
        }

        cart[fieldName][key][pos] = val;
        cartSave(db);
        createMetaUiFields(db);
    }

    function cartOverwrite(db, key, val) {
        /* write val into db.cart[key][attr], save the dataset cart and apply it.
         * attrName can be null in which case db.cart[key] will be replaced with val  */
        var cart = db.cart;
        if (!(key in db.cart))
            cart[key] = {};

        cart[key] = val;

        cartSave(db);
        createMetaUiFields(db);
    }

    function cartLoad(db) {
        /* load the entire dataset cart from the URL or - if there is no cart on the URL - from localStorage */
        var datasetName = db.name;
        var cart = {};
        var key = "cart";
        var uriStr = getVar(key, null);
        var jsonStr;
        if (uriStr!==null) {
            jsonStr = LZString.decompressFromEncodedURIComponent(uriStr);
            cart = JSON.parse(jsonStr);
            if(DEBUG) console.log("Loading cart from URL: ", cart);
        }
        else {
            var fullKey = datasetName+"###"+key;
            var comprStr = localStorage.getItem(fullKey);
            if (comprStr) {
                jsonStr = LZString.decompress(comprStr);
                cart = JSON.parse(jsonStr);
                if(DEBUG) console.log("Loading cart from local storage: ", cart);
            }
        }
        db.cart = cart;
        createMetaUiFields(db);

    }

    function onRunClusteringClick() {
        /* not used yet */
        var myArray = new ArrayBuffer(512);
        var longInt8View = new Uint8Array(myArray);

        // generate some data
        for (var i=0; i< longInt8View.length; i++) {
        longInt8View[i] = i % 256;
        }

        //let url = "http://localhost:5050/upload";
        let url = "http://localhost:5050/bin";
        var xhr = new XMLHttpRequest();
        //xhr.open("POST", url, false);
        xhr.open("GET", url, true);
        xhr.responseType = "arraybuffer";
        xhr.onload = function() { var buf = xhr.response; if(DEBUG) console.log(buf)};
        xhr.send(null);
        //xhr.send(myArray);
    }

    function resetCustomAnnotations() {
        db.removeAllCustomAnnots();
        rebuildMetaPanel();
        changeUrl({"meta":null});
        colorByDefaultField();
        localStorage.removeItem(db.name+"|customFields");
        localStorage.removeItem(db.name+"|custom");
    }

    function onCustomAnnotationsClick() {
        if (getCustomFields().length === 0) {
            alert("You have currently no custom annotations. Select a few cells and use Edit > Name selection "+
                    "to create a custom annotation field.");
        } else {
            resetCustomAnnotations();
        }
    }

    function getCustomFields() {
        return db.getMetaFields().filter(function(f) { return f.isCustom; });
    }

    function findCustomFieldByLabel(label) {
        var fields = getCustomFields();
        for (var i = 0; i < fields.length; i++)
            if (fields[i].label === label) return fields[i];
        return null;
    }

    function generateCustomFieldName() {
        var names = {};
        getCustomFields().forEach(function(f) { names[f.name] = true; });
        if (!names["custom"]) return "custom";
        var i = 1;
        while (names["custom_" + i]) i++;
        return "custom_" + i;
    }

    function getCustomFieldsObj() {
        /* the custom fields as a {name: metaInfo} object — the same shape used
         * for localStorage and for the annotation server's "data" blob */
        var fields = getCustomFields();
        var obj = {};
        for (var i = 0; i < fields.length; i++) obj[fields[i].name] = fields[i];
        return obj;
    }

    function cleanCustomText(s) {
        /* A custom annotation label or value, made safe to show anywhere: the
         * characters that could close an HTML tag or attribute become look-alikes,
         * so "Matt's cells" still reads the same. */
        return String(s==null ? "" : s).replace(/[<>"']/g, function(c) {
            return {"<":"\u2039", ">":"\u203a", "\"":"\u201d", "'":"\u2019"}[c]; });
    }

    function cleanCustomField(f) {
        /* Custom fields arrive from the annotation server, from someone else's
         * share link, or from localStorage (which a share link fills), so rebuild
         * each one from only the keys a custom field has, with checked types.
         * Returns null for something that isn't a usable custom field. */
        if (!f || typeof f !== "object" || !Array.isArray(f.arr) || !Array.isArray(f.valCounts))
            return null;
        var name = String(f.name || "").replace(/[^A-Za-z0-9_]/g, "");
        if (!name) return null;
        var valCounts = f.valCounts.map(function(vc) {
            return [cleanCustomText(vc && vc[0]), Number(vc && vc[1]) || 0]; });
        var nVals = valCounts.length;
        var arr = f.arr.map(function(v) { v = v | 0; return (v >= 0 && v < nVals) ? v : 0; });
        var ui = f.ui || {};
        function labels(l) { return Array.isArray(l) ? l.map(cleanCustomText) : undefined; }
        var colors = Array.isArray(ui.colors) ? ui.colors.map(function(c) {
            return /^[0-9a-fA-F]{6}$/.test(c) ? c : null; }) : undefined;
        var out = { name: name, label: cleanCustomText(f.label || name), type: "enum",
                    arr: arr, valCounts: valCounts, isCustom: true,
                    ui: { shortLabels: labels(ui.shortLabels) || valCounts.map(function(v) { return v[0]; }) } };
        if (ui.longLabels) out.ui.longLabels = labels(ui.longLabels);
        if (colors) out.ui.colors = colors;
        if (typeof ui.palette === "string" && /^[A-Za-z0-9_-]+$/.test(ui.palette)) out.ui.palette = ui.palette;
        return out;
    }

    function cleanCustomFieldsObj(obj) {
        /* {name: field} with every field cleaned; bad entries dropped */
        var out = {};
        if (!obj || typeof obj !== "object") return out;
        Object.keys(obj).forEach(function(k) {
            var f = cleanCustomField(obj[k]);
            if (f) out[f.name] = f;
        });
        return out;
    }

    function applyCustomFieldsObj(obj) {
        /* replace the current custom fields with the ones in obj. Existing custom
         * fields are dropped first, so this is safe to call repeatedly. */
        obj = cleanCustomFieldsObj(obj);
        db.conf.metaFields = db.getMetaFields().filter(function(f) { return !f.isCustom; });
        var names = Object.keys(obj).reverse();
        for (var i = 0; i < names.length; i++)
            db.conf.metaFields.unshift(obj[names[i]]);
    }

    function cbDatasetPath(name) {
        /* encode a (possibly hierarchical) dataset name for an API path, keeping
         * the slashes that separate collection levels */
        return name.split("/").map(encodeURIComponent).join("/");
    }

    function saveCustomFieldsToStorage() {
        var fields = getCustomFields();
        if (fields.length === 0)
            localStorage.removeItem(db.name + "|customFields");
        else
            localStorage.setItem(db.name + "|customFields", LZString.compress(JSON.stringify(getCustomFieldsObj())));
        pushCustomFieldsToServer();  // no-op unless logged in
    }

    function loadCustomFieldsFromStorage() {
        var data = localStorage.getItem(db.name + "|customFields");
        if (data) {
            var fields = cleanCustomFieldsObj(JSON.parse(LZString.decompress(data)));
            var names = Object.keys(fields).reverse();
            for (var i = 0; i < names.length; i++)
                db.conf.metaFields.unshift(fields[names[i]]);
            return;
        }
        var oldData = localStorage.getItem(db.name + "|custom");
        if (oldData) {
            var metaInfo = cleanCustomField(JSON.parse(LZString.decompress(oldData)));
            if (metaInfo) db.conf.metaFields.unshift(metaInfo);
            saveCustomFieldsToStorage();
            localStorage.removeItem(db.name + "|custom");
        }
    }

    // ---- annotation sync with the account system (cbAnnotServer) ----

    function saveAnnotationsToServer(onOk, onErr) {
        /* upsert the current custom annotations to the logged-in user's account */
        cbApiPost("/api/annotations/" + cbDatasetPath(db.name),
            { data: getCustomFieldsObj() }, onOk, onErr);
    }

    function pushCustomFieldsToServer() {
        /* mirror annotations to the user's account on every local save. Sends an
         * empty object to clear when there are none. Fire-and-forget. */
        if (!isLoggedIn() || !db || !db.name) return;
        saveAnnotationsToServer(
            function() { /* saved */ },
            function(msg) { if (window.console) console.log("cbAnnot: could not save annotations to server: " + msg); });
    }

    function syncCustomFieldsFromServer() {
        /* on dataset load, if logged in, pull the server copy (which wins over the
         * local copy). If the server has nothing yet but local fields exist, push
         * those up so the account picks up annotations made before signing in. */
        if (!db || !db.name) return;
        checkLoginState(function(user) {
            if (!user || !user.loggedIn) return;
            $.ajax({
                url: cbApiUrl("/api/annotations/" + cbDatasetPath(db.name)),
                dataType: "json",
                xhrFields: { withCredentials: true }
            }).done(function(resp) {
                if (resp && resp.data) {
                    applyCustomFieldsObj(resp.data);
                    localStorage.setItem(db.name + "|customFields", LZString.compress(JSON.stringify(resp.data)));
                    if ($("#tpMetaPanel").length) rebuildMetaPanel();
                } else if (getCustomFields().length > 0) {
                    pushCustomFieldsToServer();
                }
            });
        });
    }

    function loadSharedAnnotations(token, onDone) {
        /* load a shared annotation set by token (no login required) and apply it.
         * Caches to localStorage but does NOT push to the server — the set belongs
         * to whoever created the link, not the current viewer. */
        $.ajax({
            url: cbApiUrl("/api/annotations/shared/" + encodeURIComponent(token)),
            dataType: "json",
            xhrFields: { withCredentials: true }
        }).done(function(resp) {
            if (resp && resp.ok && resp.data && Object.keys(resp.data).length > 0) {
                applyCustomFieldsObj(resp.data);
                localStorage.setItem(db.name + "|customFields", LZString.compress(JSON.stringify(resp.data)));
                if ($("#tpMetaPanel").length) rebuildMetaPanel();
                if (onDone) onDone(null, resp);
            } else if (onDone)
                onDone("This shared link has no annotations.", null);
        }).fail(function() {
            if (onDone) onDone("Could not load shared annotations (invalid or expired link).", null);
        });
    }

    function removeOneCustomAnnotation(fieldName) {
        db.conf.metaFields = db.getMetaFields().filter(function(f) { return !(f.isCustom && f.name === fieldName); });
        saveCustomFieldsToStorage();
        rebuildMetaPanel();
        var remaining = getCustomFields();
        if (remaining.length > 0) colorByMetaField(remaining[0].name);
        else { changeUrl({"meta": null}); colorByDefaultField(); }
    }

    function onExportAnnotationsClick() {
        var fields = getCustomFields();
        if (fields.length === 0) {
            alert("No custom annotations to export. Select cells and click Annotate selected to create some.");
            return;
        }
        var lines = [];
        var headers = ["cell_index"].concat(fields.map(function(f) { return sheetText(f.label); }));
        lines.push(headers.join("\t"));
        var cellCount = db.conf.sampleCount;
        for (var i = 0; i < cellCount; i++) {
            var row = [i];
            for (var j = 0; j < fields.length; j++) {
                var intVal = fields[j].arr[i];
                row.push(sheetText(fields[j].ui.shortLabels[intVal]));
            }
            lines.push(row.join("\t"));
        }
        var blob = new Blob([lines.join("\n")], {type: "text/plain;charset=utf-8"});
        saveAs(blob, (db.name || "annotations") + ".custom_annotations.tsv");
    }

    function buildAnnotMgrTable() {
        var fields = getCustomFields();
        var container = $('#tpAnnotMgrTable');
        container.empty();
        if (fields.length === 0) {
            container.html('<p style="color:#888;margin:8px 0">No custom annotation fields. Select cells and click <b>Annotate selected</b>, or use <b>Add annotation field</b> above.</p>');
            return;
        }
        var htmls = [];
        htmls.push('<table style="width:100%;border-collapse:collapse">');
        htmls.push('<tr>' +
            '<th style="text-align:left;padding:4px 8px;border-bottom:1px solid #ccc">Field label</th>' +
            '<th style="text-align:left;padding:4px 8px;border-bottom:1px solid #ccc">Values</th>' +
            '<th style="border-bottom:1px solid #ccc"></th></tr>');

        fields.forEach(function(f) {
            var activeVals = f.valCounts.filter(function(v) { return v[1] > 0 && v[0] !== "No annotation"; });
            var valCount = activeVals.length;
            // field header row
            htmls.push('<tr class="tpAnnotFieldRow" data-field-name="'+f.name+'" style="border-top:1px solid #ddd">');
            htmls.push('<td style="padding:6px 8px">');
            htmls.push('<span class="tpAnnotToggle" style="cursor:pointer;margin-right:6px;display:inline-block;width:1em">&#9658;</span>');
            htmls.push('<span class="tpAnnotFieldLabel">'+f.label+'</span>');
            htmls.push('<input class="tpAnnotFieldInput tpDialogInput" style="display:none;width:160px" value="'+f.label+'">');
            htmls.push('</td>');
            htmls.push('<td style="padding:6px 8px;color:#888;font-size:0.9em">'+valCount+' value'+(valCount===1?'':'s')+'</td>');
            htmls.push('<td style="padding:6px 8px;white-space:nowrap">');
            htmls.push('<button class="tpAnnotRenameBtn" style="margin-right:4px">Rename</button>');
            htmls.push('<button class="tpAnnotSaveBtn" style="display:none;margin-right:4px">Save</button>');
            htmls.push('<button class="tpAnnotCancelBtn" style="display:none;margin-right:4px">Cancel</button>');
            htmls.push('<button class="tpAnnotRemoveBtn">Remove</button>');
            htmls.push('</td></tr>');

            // value rows (hidden by default)
            f.valCounts.forEach(function(vc, intKey) {
                if (intKey === 0 || vc[1] === 0) return; // skip "No annotation" and empty
                htmls.push('<tr class="tpAnnotValRow" data-field-name="'+f.name+'" data-int-key="'+intKey+'" style="display:none;background:#f9f9f9">');
                htmls.push('<td style="padding:4px 8px 4px 32px">');
                htmls.push('<span class="tpAnnotValLabel">'+vc[0]+'</span>');
                htmls.push('<input class="tpAnnotValInput tpDialogInput" style="display:none;width:150px" value="'+vc[0]+'">');
                htmls.push('</td>');
                htmls.push('<td style="padding:4px 8px;color:#aaa;font-size:0.85em">'+vc[1]+' cell'+(vc[1]===1?'':'s')+'</td>');
                htmls.push('<td style="padding:4px 8px;white-space:nowrap">');
                htmls.push('<button class="tpAnnotValRenameBtn" style="margin-right:4px">Rename</button>');
                htmls.push('<button class="tpAnnotValSaveBtn" style="display:none;margin-right:4px">Save</button>');
                htmls.push('<button class="tpAnnotValCancelBtn" style="display:none;margin-right:4px">Cancel</button>');
                htmls.push('<button class="tpAnnotValDeleteBtn">Delete</button>');
                htmls.push('</td></tr>');
            });
        });
        htmls.push('</table>');
        container.html(htmls.join(''));

        // --- field row handlers ---
        container.find('.tpAnnotToggle').click(function() {
            var fieldName = $(this).closest('tr').data('field-name');
            var valRows = container.find('.tpAnnotValRow[data-field-name="'+fieldName+'"]');
            var isOpen = valRows.first().is(':visible');
            valRows.toggle(!isOpen);
            $(this).html(isOpen ? '&#9658;' : '&#9660;');
        });

        container.find('.tpAnnotRenameBtn').click(function() {
            var row = $(this).closest('tr');
            row.find('.tpAnnotFieldLabel').hide();
            row.find('.tpAnnotFieldInput').show().focus().select();
            $(this).hide();
            row.find('.tpAnnotSaveBtn, .tpAnnotCancelBtn').show();
        });
        container.find('.tpAnnotFieldInput').keydown(function(e) {
            if (e.which === 13) $(this).closest('tr').find('.tpAnnotSaveBtn').click();
        });
        container.find('.tpAnnotSaveBtn').click(function() {
            var row = $(this).closest('tr');
            var fieldName = row.data('field-name');
            var newLabel = row.find('.tpAnnotFieldInput').val().trim();
            if (!newLabel) return;
            var metaInfo = db.getMetaFields().find(function(f) { return f.name === fieldName; });
            if (metaInfo) {
                metaInfo.label = newLabel;
                saveCustomFieldsToStorage();
                rebuildMetaPanel();
                if (gLegend.metaInfo && gLegend.metaInfo.name === fieldName)
                    colorByMetaField(fieldName);
            }
            row.find('.tpAnnotFieldLabel').text(newLabel).show();
            row.find('.tpAnnotFieldInput').hide();
            row.find('.tpAnnotRenameBtn').show();
            row.find('.tpAnnotSaveBtn, .tpAnnotCancelBtn').hide();
        });
        container.find('.tpAnnotCancelBtn').click(function() {
            var row = $(this).closest('tr');
            row.find('.tpAnnotFieldLabel').show();
            row.find('.tpAnnotFieldInput').hide();
            row.find('.tpAnnotRenameBtn').show();
            row.find('.tpAnnotSaveBtn, .tpAnnotCancelBtn').hide();
        });
        container.find('.tpAnnotRemoveBtn').click(function() {
            var fieldName = $(this).closest('tr').data('field-name');
            removeOneCustomAnnotation(fieldName);
            buildAnnotMgrTable();
        });

        // --- value row handlers ---
        container.find('.tpAnnotValRenameBtn').click(function() {
            var row = $(this).closest('tr');
            row.find('.tpAnnotValLabel').hide();
            row.find('.tpAnnotValInput').show().focus().select();
            $(this).hide();
            row.find('.tpAnnotValSaveBtn, .tpAnnotValCancelBtn').show();
        });
        container.find('.tpAnnotValInput').keydown(function(e) {
            if (e.which === 13) $(this).closest('tr').find('.tpAnnotValSaveBtn').click();
        });
        container.find('.tpAnnotValSaveBtn').click(function() {
            var row = $(this).closest('tr');
            var fieldName = row.data('field-name');
            var intKey = parseInt(row.data('int-key'));
            var newName = row.find('.tpAnnotValInput').val().trim();
            if (!newName) return;
            var metaInfo = db.getMetaFields().find(function(f) { return f.name === fieldName; });
            if (metaInfo) {
                metaInfo.ui.shortLabels[intKey] = newName;
                metaInfo.valCounts[intKey][0] = newName;
                saveCustomFieldsToStorage();
                if (gLegend.metaInfo && gLegend.metaInfo.name === fieldName)
                    colorByMetaField(fieldName);
            }
            row.find('.tpAnnotValLabel').text(newName).show();
            row.find('.tpAnnotValInput').hide();
            row.find('.tpAnnotValRenameBtn').show();
            row.find('.tpAnnotValSaveBtn, .tpAnnotValCancelBtn').hide();
        });
        container.find('.tpAnnotValCancelBtn').click(function() {
            var row = $(this).closest('tr');
            row.find('.tpAnnotValLabel').show();
            row.find('.tpAnnotValInput').hide();
            row.find('.tpAnnotValRenameBtn').show();
            row.find('.tpAnnotValSaveBtn, .tpAnnotValCancelBtn').hide();
        });
        container.find('.tpAnnotValDeleteBtn').click(function() {
            var row = $(this).closest('tr');
            var fieldName = row.data('field-name');
            var intKey = parseInt(row.data('int-key'));
            var metaInfo = db.getMetaFields().find(function(f) { return f.name === fieldName; });
            if (metaInfo) deleteAnnotationValue(intKey, metaInfo);
            buildAnnotMgrTable();
        });
    }

    function onCustomAnnotationsManagerClick() {
        var htmls = [];
        // the format that parseAnnotationFile() reads and onExportAnnotationsClick() writes.
        // No apostrophes: the text goes into a single-quoted title attribute.
        var importHelp = "<b>File format</b>: a tab-separated or comma-separated text file (.tsv, .csv or .txt). " +
            "The first line is the header: the first column must be called <b>cell_index</b>, every further " +
            "column is one annotation field, the header is the name of the field.<br>" +
            "Every other line is one cell: cell_index is the position of the cell in this dataset, " +
            "starting at 0, in the order of the cells in the dataset files, followed by the values of the " +
            "fields for this cell. Cells that are not in the file, or with an empty value, get the " +
            "value <i>No annotation</i>.<br>" +
            "If a field has the same name as one of your custom annotation fields, you can choose to import it " +
            "as a new field or to replace yours.<br>" +
            "Example:<br><tt>cell_index&nbsp;&nbsp;myClusters<br>0&nbsp;&nbsp;T cells<br>1&nbsp;&nbsp;B cells</tt><br>" +
            "<i>Export to file</i> writes this format, so an exported file can be imported again.";
        htmls.push('<div style="margin-bottom:6px">');
        htmls.push('<button id="tpAnnotImportBtn">Import from file</button>');
        htmlAddInfoIcon(htmls, importHelp, "bottom");
        htmls.push('<input type="file" id="tpAnnotImportFile" style="display:none" accept=".tsv,.txt,.csv">');
        htmls.push('</div>');
        htmls.push('<div style="margin-bottom:12px">');
        htmls.push('<button id="tpAnnotExportBtn">Export to file</button>');
        htmlAddInfoIcon(htmls, "Saves all custom annotation fields to a tab-separated file: one line per cell, " +
            "the first column is cell_index, then one column per field. It can be imported again with " +
            "<i>Import from file</i>, also into another web browser.", "bottom");
        htmls.push('</div>');

        // sharing via the account system — only when the login feature is on
        // (cb.conf showLogin). Otherwise just the file import/export above.
        if (cbLoginEnabled()) {
            htmls.push('<div style="margin-bottom:6px">');
            htmls.push('<button id="tpAnnotShareBtn">Share these annotations</button>');
            htmls.push('<span id="tpAnnotShareHint" style="color:#888;margin-left:8px"></span>');
            htmls.push('</div>');
            htmls.push('<div id="tpAnnotShareResult" style="margin-bottom:12px"></div>');
            htmls.push('<div style="margin-bottom:12px">');
            htmls.push('<input type="text" id="tpAnnotLoadToken" placeholder="Paste a share link or token" style="width:55%">');
            htmls.push(' <button id="tpAnnotLoadBtn">Load shared</button>');
            htmls.push('</div>');
        }

        htmls.push('<div style="margin-bottom:12px">');
        htmls.push('<button id="tpAnnotAddBtn">Add annotation field</button>');
        htmlAddInfoIcon(htmls, "Creates a new field. If cells are selected, opens the dialog to annotate them in the " +
            "new field. Otherwise all cells have the value <i>No annotation</i> in the new field, select cells and " +
            "use <i>Annotate selected</i> to give them a value.", "bottom");
        htmls.push('<span id="tpAnnotAddBox" style="display:none"> Name: ');
        htmls.push('<input type="text" class="tpDialogInput" id="tpAnnotAddName" style="width:180px"> ');
        htmls.push('<button id="tpAnnotAddOk">Add</button></span>');
        htmls.push('</div>');

        htmls.push('<div id="tpAnnotMgrTable"></div>');

        var buttons = [
            {text: "Remove all", click: function() {
                if (getCustomFields().length === 0) return;
                if (!confirm("Remove all custom annotation fields?")) return;
                resetCustomAnnotations();
                buildAnnotMgrTable();
            }},
            {text: "Close", click: function() { $(this).dialog("close"); }}
        ];
        showDialogBox(htmls, "Custom Annotations", {height: 420, width: 560, buttons: buttons});
        buildAnnotMgrTable();
        activateTooltip("#tpDialog .hasTooltip");

        $('#tpAnnotAddBtn').click(function() {
            if (renderer.hasSelected()) {
                // annotate the selected cells right away, in a new field
                $("#tpDialog").dialog("close");
                onSelectNameClick(true);
                return;
            }
            $('#tpAnnotAddBox').show();
            $('#tpAnnotAddName').focus();
        });
        function addFieldFromBox() {
            var label = $('#tpAnnotAddName').val().trim();
            if (label==="")
                return;
            if (findCustomFieldByLabel(label)) {
                alert("There is already a custom annotation field called '"+label+"'.");
                return;
            }
            addEmptyAnnotField(label);
            saveCustomFieldsToStorage();
            $('#tpAnnotAddName').val("");
            $('#tpAnnotAddBox').hide();
            buildAnnotMgrTable();
        }
        $('#tpAnnotAddOk').click(addFieldFromBox);
        $('#tpAnnotAddName').on("keydown", function(ev) { if (ev.key==="Enter") addFieldFromBox(); });

        // sharing controls exist only when the login feature is on (see the
        // matching cbLoginEnabled() guard where they are rendered above).
        if (cbLoginEnabled()) {
            // share button is only meaningful when signed in
            if (isLoggedIn()) {
                $('#tpAnnotShareBtn').click(onShareAnnotationsClick);
            } else {
                $('#tpAnnotShareBtn').prop('disabled', true);
                $('#tpAnnotShareHint').html('<a href="#" id="tpAnnotSignIn" style="color:#337ab7;text-decoration:underline">Sign in</a> to create a shareable link.');
                // the account dialog replaces this one (both are #tpDialog)
                $('#tpAnnotSignIn').click(function(ev) { ev.preventDefault(); showLoginDialog("signin"); });
            }
            $('#tpAnnotLoadBtn').click(function() {
                var raw = $('#tpAnnotLoadToken').val().trim();
                if (!raw) return;
                // accept a full share URL, a .../shared/<token> path, or a bare token
                var token = raw;
                var m = raw.match(/[?&]annotShare=([^&\s]+)/);
                if (m) token = decodeURIComponent(m[1]);
                else if (raw.indexOf("/") !== -1) { var parts = raw.split("/"); token = parts[parts.length - 1]; }
                loadSharedAnnotations(token, function(err) {
                    if (err) { alert(err); return; }
                    buildAnnotMgrTable();
                    var first = getCustomFields()[0];
                    if (first) colorByMetaField(first.name);
                    alert("Loaded shared annotations.");
                });
            });
        }

        $('#tpAnnotExportBtn').click(onExportAnnotationsClick);
        $('#tpAnnotImportBtn').click(function() { $('#tpAnnotImportFile').click(); });
        $('#tpAnnotImportFile').change(function() {
            var file = this.files[0];
            this.value = ""; // so that choosing the same file again triggers a change
            if (!file) return;
            Papa.parse(file, {
                skipEmptyLines: true,
                complete: function(results) {
                    var parsed = parseAnnotationFile(results.data);
                    if (parsed.error) { alert(parsed.error); return; }
                    showImportChoiceDialog(parsed.fields, file.name);
                },
                error: function(err) { alert("Could not parse file: " + err.message); }
            });
        });
    }

    function onShareAnnotationsClick() {
        /* save the current annotations to the server, then create a share link */
        if (getCustomFields().length === 0) {
            alert("No custom annotations to share yet. Create some with Edit > Name selection.");
            return;
        }
        var btn = $('#tpAnnotShareBtn');
        btn.prop('disabled', true);
        // save first so the share endpoint has an annotation row to point at
        saveAnnotationsToServer(function() {
            cbApiPost("/api/annotations/" + cbDatasetPath(db.name) + "/share", {},
                function(resp) {
                    btn.prop('disabled', false);
                    var url = new URL(window.location.href);
                    url.searchParams.set("annotShare", resp.token);
                    var shareUrl = url.toString();
                    $('#tpAnnotShareResult').html(
                        '<div style="margin-bottom:4px">Shareable link (anyone with it can view these annotations):</div>');
                    var inp = $('<input type="text" readonly style="width:100%">').val(shareUrl);
                    $('#tpAnnotShareResult').append(inp);
                    inp.select();
                },
                function(msg) { btn.prop('disabled', false); alert("Could not create share link: " + msg); });
        }, function(msg) {
            btn.prop('disabled', false);
            alert("Could not save annotations before sharing: " + msg);
        });
    }

    // ----------------------------------------------------------------------
    // Account system (cbAnnotServer). Sign in / sign up / password reset UI and
    // the helpers the rest of the frontend uses to talk to the auth API. The
    // backend lives in src/cbAnnotServer/ and is served under /api on the same
    // host in production; for local dev set window.cbAnnotApiBase to e.g.
    // "http://localhost:5000" to point at a Flask dev server on another port.
    // ----------------------------------------------------------------------

    function parseClientConf(text) {
        /* parse a simple key=value config file. Lines starting with # and blank
         * lines are ignored. Returns an object of key -> value (both trimmed). */
        var conf = {};
        var lines = text.split("\n");
        for (var i = 0; i < lines.length; i++) {
            var line = lines[i].trim();
            if (line === "" || line.charAt(0) === "#")
                continue;
            var eq = line.indexOf("=");
            if (eq === -1)
                continue;
            conf[line.substring(0, eq).trim()] = line.substring(eq + 1).trim();
        }
        return conf;
    }

    function loadClientConf(onDone) {
        /* Load the site config file "cb.conf" from the web root, if present, and
         * apply it before the rest of the app starts. This is the Cell Browser's
         * analog of the Genome Browser's hg.conf, but it is read by the browser.
         * It is deployed into the web document root (not overwritten by cbUpgrade),
         * so a mirror or sandbox can, for example, point the login feature at
         * another server without a code release. A missing file is normal (most
         * installs run with the built-in defaults), so a 404 is not an error. */
        $.ajax({ url: "cb.conf", dataType: "text", cache: false })
            .done(function(text) {
                gClientConf = parseClientConf(text);
                // an explicit annotApiBase in the file wins over any built-in
                // default (and over a window.cbAnnotApiBase set for local dev)
                if ("annotApiBase" in gClientConf)
                    window.cbAnnotApiBase = gClientConf["annotApiBase"];
                // dataRoot lets a directory that holds only the code (index.html
                // and js/) read its datasets from another directory or server,
                // e.g. a personal sandbox pointing at the shared data tree. This
                // runs before mainInit(), so every data load below sees it.
                if ("dataRoot" in gClientConf)
                    cbUtil.setDataRoot(gClientConf["dataRoot"]);
            })
            .fail(function() {
                gClientConf = {};   // no config file deployed: use built-in defaults
            })
            .always(function() {
                onDone();
            });
    }

    function cbLoginEnabled() {
        /* Is the login / account system turned on for this site? It is gated
         * behind the "showLogin" flag in cb.conf (see loadClientConf), the Cell
         * Browser analog of the feature flags in the Genome Browser's hg.conf.
         * The flag defaults to OFF, so the feature stays hidden everywhere
         * unless a site's cb.conf opts in with e.g. "showLogin=on". This keeps
         * the still-in-progress login from leaking onto installs (like the main
         * cells.ucsc.edu site) that have not turned it on. */
        if (gClientConf === null)
            return false;   // config not loaded yet: treat as off
        var v = (gClientConf["showLogin"] || "").trim().toLowerCase();
        return (v === "on" || v === "true" || v === "1" || v === "yes");
    }

    function cbDeEnabled() {
        /* Is the differential-expression feature turned on for this site? Gated
         * behind the "showDiffExp" flag in cb.conf, exactly like showLogin above.
         * Defaults to OFF so the still-in-progress DE UI (whose statistics are a
         * placeholder until the compute backend is wired up) does not leak onto
         * installs like cells.ucsc.edu. A site opts in with "showDiffExp=on". */
        if (gClientConf === null)
            return false;
        var v = (gClientConf["showDiffExp"] || "").trim().toLowerCase();
        return (v === "on" || v === "true" || v === "1" || v === "yes");
    }

    function deAvailable() {
        /* DE is on for this site and the open dataset has a gene matrix. ATAC
         * datasets index peaks, not genes, and the server refuses them. */
        if (!cbDeEnabled())
            return false;
        return !(db && db.conf && db.isAtacMode());
    }

    function cbApiUrl(path) {
        /* build a full URL to an auth/annotation API endpoint */
        var base = (window.cbAnnotApiBase || "");
        return base.replace(/\/+$/, "") + path;
    }

    function cbApiPost(path, data, onOk, onErr) {
        /* POST JSON to the API. onOk(resp) on success, onErr(msg, status) on failure. */
        $.ajax({
            url: cbApiUrl(path),
            method: "POST",
            contentType: "application/json",
            dataType: "json",
            data: JSON.stringify(data || {}),
            xhrFields: { withCredentials: true }  // send/receive the session cookie cross-origin in dev
        }).done(function(resp) {
            onOk(resp);
        }).fail(function(xhr) {
            var msg = "Something went wrong. Please try again.";
            try {
                var j = JSON.parse(xhr.responseText);
                if (j && j.error) msg = j.error;
            } catch (e) { /* leave default message */ }
            if (onErr) onErr(msg, xhr.status);
        });
    }

    function isLoggedIn() {
        return !!(gCbUser && gCbUser.loggedIn);
    }

    function checkLoginState(onDone) {
        /* ask the server who we are (once), then update the account menu */
        if (!cbLoginEnabled()) { gCbUser = false; if (onDone) onDone(false); return; }
        if (gCbUser !== null) { if (onDone) onDone(gCbUser); return; }
        $.ajax({
            url: cbApiUrl("/api/auth/me"),
            dataType: "json",
            xhrFields: { withCredentials: true }
        }).done(function(data) {
            gCbUser = (data && data.loggedIn) ? data : false;
            refreshAuthUi();
            if (onDone) onDone(gCbUser);
        }).fail(function() {
            // No auth backend reachable (e.g. static-only deployment) — treat as logged out.
            gCbUser = false;
            refreshAuthUi();
            if (onDone) onDone(false);
        });
    }

    function fetchAuthProviders(onDone) {
        /* Ask the backend which sign-in providers are live (password + which
         * OAuth providers are configured). Cached after the first call. Falls
         * back to password-only if the endpoint is missing (older backend). */
        if (gAuthProviders !== null) { if (onDone) onDone(gAuthProviders); return; }
        $.ajax({
            url: cbApiUrl("/api/auth/providers"),
            dataType: "json",
            xhrFields: { withCredentials: true }
        }).done(function(data) {
            gAuthProviders = data || { password: true, providers: [] };
            if (!gAuthProviders.providers)
                gAuthProviders.providers = [];   // older backend: no OAuth at all
            if (onDone) onDone(gAuthProviders);
        }).fail(function() {
            gAuthProviders = { password: true, providers: [] };
            if (onDone) onDone(gAuthProviders);
        });
    }

    function oauthSignIn(provider, isLink) {
        /* Start the OAuth flow. This must be a top-level navigation (not an
         * AJAX call): the provider shows its own consent page and then redirects
         * back to our callback, which drops the user back into the app already
         * signed in.
         * isLink adds ?link=1, which the backend reads as "add this as another
         * way to sign in to the account I am already using" rather than "sign
         * me in" -- see _link_identity() in oauth.py. */
        var url = cbApiUrl("/api/auth/oauth/" + provider + "/login");
        window.location.href = isLink ? (url + "?link=1") : url;
    }

    function oauthButton(prov, isLink) {
        /* One provider button. The label comes from the server's conf file, so
         * it is built with .text() rather than string concatenation -- a label
         * is operator-supplied, not developer-supplied. */
        return $("<button>")
            .attr("type", "button")
            .addClass("tpOAuthBtn ui-button ui-widget ui-corner-all")
            .attr("data-provider", prov.slug)
            .data("provider", prov.slug)
            .text(prov.label || ("Sign in with " + prov.slug))
            .click(function() { oauthSignIn(prov.slug, isLink); });
    }

    function renderOAuthButtons() {
        /* Fill #tpOAuthRow with a button per configured provider, in the order
         * the server listed them. Nothing here knows the name of any particular
         * provider: adding one is a server-side conf change. Hidden entirely
         * when no OAuth provider is configured, so a password-only backend shows
         * the plain email/password dialog with nothing extra. */
        var row = $("#tpOAuthRow");
        if (row.length === 0)
            return;
        fetchAuthProviders(function(p) {
            var provs = p.providers || [];
            if (provs.length === 0) { row.hide(); return; }
            row.empty();
            for (var i = 0; i < provs.length; i++)
                row.append(oauthButton(provs[i], false));
            row.append("<div class='tpOAuthOr'><span>or use an email and password</span></div>");
            row.show();
        });
    }

    function refreshAuthUi() {
        /* set the account menu label + dropdown to match gCbUser */
        var label = $("#tpAccountLabel");
        var menu = $("#tpAccountDropdown");
        if (label.length === 0 || menu.length === 0)
            return;  // menu bar not built yet

        if (isLoggedIn()) {
            var who = gCbUser.display_name || gCbUser.email;
            label.text(who);
            var items = [];
            items.push('<li class="dropdown-header" style="padding:3px 20px">Signed in as<br><span id="tpAccountEmail"></span></li>');
            items.push('<li role="separator" class="divider"></li>');
            items.push('<li><a href="#" id="tpLinkedSignInsLink">Linked sign-ins&hellip;</a></li>');
            items.push('<li><a href="#" id="tpSignOutLink">Sign out</a></li>');
            menu.html(items.join(""));
            // set via .text() rather than HTML — email is user-controlled and the
            // server's validation allows characters like < and >
            $("#tpAccountEmail").text(gCbUser.email);
        } else {
            label.text("Sign in");
            menu.html('<li><a href="#" id="tpSignInLink">Sign in / Create account&hellip;</a></li>');
        }
    }

    function cbSignOut() {
        cbApiPost("/api/auth/logout", {}, function() {
            gCbUser = false;
            refreshAuthUi();
        }, function() {
            // even if the call failed, drop local state so the UI reflects logged-out
            gCbUser = false;
            refreshAuthUi();
        });
    }

    function authShowTab(pane) {
        /* switch the visible pane in the login dialog */
        $(".tpAuthPane").hide();
        $("#tpAuthPane_" + pane).show();
        $(".tpAuthTab").removeClass("tpAuthTabActive");
        $(".tpAuthTab[data-pane='" + pane + "']").addClass("tpAuthTabActive");
        $("#tpAuthMsg").removeClass("tpAuthMsgOk").text("");
    }

    function authMsg(text, isOk) {
        var el = $("#tpAuthMsg");
        el.text(text || "");
        if (isOk) el.addClass("tpAuthMsgOk"); else el.removeClass("tpAuthMsgOk");
    }

    function showLinkedSignInsDialog() {
        /* Manage the ways this account can sign in: the password, plus each
         * linked external provider.
         *
         * This exists because the same person can reach us through more than
         * one issuer -- signing in with Google directly and through a broker
         * like CILogon produces two different subjects. Without a way to link
         * them, the second one silently becomes a second, empty account with
         * none of the user's saved annotations. Linking from here attaches the
         * new identity to the account they are already signed in to. */
        if (!isLoggedIn()) { showLoginDialog("signin"); return; }

        var htmls = [];
        htmls.push("<style>"
            + "#tpLinkedList{list-style:none;padding:0;margin:0 0 14px 0}"
            + "#tpLinkedList li{padding:6px 0;border-bottom:1px solid #eee;display:flex;align-items:center}"
            + "#tpLinkedList li .tpLinkedWho{flex:1}"
            + "#tpLinkedList li .tpLinkedSub{color:#888;font-size:90%}"
            + "#tpLinkedMsg{color:#b00;min-height:1.1em;margin:8px 0}"
            + "#tpLinkedMsg.tpAuthMsgOk{color:#080}"
            + "#tpLinkedAddRow button.tpOAuthBtn{display:block;width:100%;margin-bottom:8px;padding:8px}"
            + "</style>");
        htmls.push("<div id='tpLinkedMsg'></div>");
        htmls.push("<ul id='tpLinkedList'><li>Loading&hellip;</li></ul>");
        htmls.push("<div style='font-weight:bold;margin-bottom:6px'>Add another way to sign in</div>");
        htmls.push("<div id='tpLinkedAddRow'></div>");

        $("#tpLinkedDialog").remove();
        $(document.body).append("<div id='tpLinkedDialog' style='display:none'>" + htmls.join("") + "</div>");
        $("#tpLinkedDialog").dialog({
            modal: true,
            title: "Linked sign-ins",
            width: 460,
            closeOnEscape: true,
            close: function() { $("#tpLinkedDialog").remove(); }
        });

        refreshLinkedSignIns();

        // The "add" buttons start the same OAuth flow as the sign-in dialog,
        // but with link=1 so the callback attaches rather than creates.
        fetchAuthProviders(function(p) {
            var row = $("#tpLinkedAddRow");
            if (row.length === 0)
                return;   // dialog closed while the request was in flight
            var provs = p.providers || [];
            row.empty();
            if (provs.length === 0) {
                row.text("This site has no external sign-in providers configured.");
                return;
            }
            for (var i = 0; i < provs.length; i++)
                row.append(oauthButton(provs[i], true));
        });
    }

    function linkedMsg(text, isOk) {
        var el = $("#tpLinkedMsg");
        el.text(text || "");
        if (isOk) el.addClass("tpAuthMsgOk"); else el.removeClass("tpAuthMsgOk");
    }

    function refreshLinkedSignIns() {
        /* (Re)fill the list in the linked-sign-ins dialog from the server. */
        $.ajax({
            url: cbApiUrl("/api/auth/identities"),
            dataType: "json",
            xhrFields: { withCredentials: true }
        }).done(function(data) {
            var list = $("#tpLinkedList");
            if (list.length === 0)
                return;   // dialog closed while the request was in flight
            list.empty();

            if (data.hasPassword)
                list.append($("<li>").append($("<span>").addClass("tpLinkedWho")
                    .append($("<b>").text("Password"))
                    .append($("<div>").addClass("tpLinkedSub")
                        .text((gCbUser && gCbUser.email) || ""))));

            var ids = data.identities || [];
            // How many ways in are there in total? The server refuses to remove
            // the last one, so disable the button rather than offer a click
            // that can only fail.
            var total = ids.length + (data.hasPassword ? 1 : 0);

            for (var i = 0; i < ids.length; i++) {
                var ident = ids[i];
                // Provider slug, email and name all come from an external
                // identity provider, so build with .text(), never HTML.
                var who = $("<span>").addClass("tpLinkedWho")
                    .append($("<b>").text(ident.provider))
                    .append($("<div>").addClass("tpLinkedSub")
                        .text(ident.email || ident.display_name || ""));
                var btn = $("<button>").attr("type", "button")
                    .addClass("ui-button ui-widget ui-corner-all")
                    .text("Unlink")
                    .data("identityId", ident.id);
                if (total < 2)
                    btn.prop("disabled", true)
                       .attr("title", "This is the only way to sign in to this account");
                else
                    btn.click(onUnlinkClick);
                list.append($("<li>").append(who).append(btn));
            }

            if (list.children().length === 0)
                list.append($("<li>").text("No sign-in methods on record."));
        }).fail(function() {
            $("#tpLinkedList").empty().append($("<li>").text("Could not load your sign-in methods."));
        });
    }

    function onUnlinkClick() {
        var btn = $(this);
        var id = btn.data("identityId");
        if (!confirm("Remove this sign-in from your account? Your saved annotations are not affected."))
            return;
        btn.prop("disabled", true);
        $.ajax({
            url: cbApiUrl("/api/auth/identities/" + id),
            method: "DELETE",
            dataType: "json",
            xhrFields: { withCredentials: true }
        }).done(function() {
            linkedMsg("Sign-in removed.", true);
            checkLoginState(function() { refreshLinkedSignIns(); });
        }).fail(function(xhr) {
            btn.prop("disabled", false);
            var msg = (xhr.responseJSON && xhr.responseJSON.error) || "could not remove this sign-in";
            linkedMsg(msg, false);
        });
    }

    function handleOAuthReturn() {
        /* The OAuth callback redirects the browser back here with a cbAuth
         * query parameter saying how it went (see _back_to_app in oauth.py).
         * Report it, then strip our parameters from the URL so a reload or a
         * bookmark does not carry them along. */
        if (typeof URLSearchParams === "undefined")
            return;
        var params = new URLSearchParams(window.location.search);
        var status = params.get("cbAuth");
        if (!status)
            return;
        var provider = params.get("provider") || "that provider";
        var reason = params.get("reason");

        if (status === "linked")
            alert("Sign-in method added: " + provider + ".");
        else if (reason === "link-taken")
            alert("That " + provider + " login is already attached to a different Cell Browser "
                + "account. Sign in to that account instead, or contact us to have the two merged.");
        else if (reason === "no-subject")
            alert("That sign-in provider did not return enough information to identify you. "
                + "Please try a different sign-in method.");
        else
            alert("Sign-in failed. Please try again.");

        // Drop our own parameters, keep everything else the app put there.
        params.delete("cbAuth");
        params.delete("provider");
        params.delete("reason");
        var qs = params.toString();
        window.history.replaceState({}, "",
            window.location.pathname + (qs ? "?" + qs : "") + window.location.hash);
    }

    function showLoginDialog(initialTab) {
        /* modal with three tabs: Sign In, Create Account, Forgot Password */
        var htmls = [];

        htmls.push("<style>"
            + "#tpAuthTabBar button.tpAuthTab{margin-right:4px;padding:4px 10px;border:1px solid #ccc;background:#f5f5f5;border-radius:3px;cursor:pointer}"
            + "#tpAuthTabBar button.tpAuthTabActive{background:#fff;border-bottom-color:#fff;font-weight:bold}"
            + ".tpAuthPane label{display:block;margin-top:8px;font-weight:normal}"
            + ".tpAuthPane input{width:100%;box-sizing:border-box}"
            + ".tpAuthPane button.tpAuthSubmit{margin-top:14px}"
            + "#tpAuthMsg{color:#b00;min-height:1.1em;margin:10px 0}"
            + "#tpAuthMsg.tpAuthMsgOk{color:#080}"
            + "#tpOAuthRow{margin-bottom:12px}"
            + "#tpOAuthRow button.tpOAuthBtn{display:block;width:100%;margin-bottom:8px;padding:8px}"
            + "#tpOAuthRow .tpOAuthOr{text-align:center;border-bottom:1px solid #ddd;line-height:0.1em;margin:14px 0 4px}"
            + "#tpOAuthRow .tpOAuthOr span{background:#fff;padding:0 10px;color:#888;font-size:90%}"
            + "</style>");

        // OAuth sign-in buttons (Google / ORCID), filled in asynchronously by
        // renderOAuthButtons() from GET /api/auth/providers. Stays hidden if no
        // OAuth provider is configured on the backend.
        htmls.push("<div id='tpOAuthRow' style='display:none'></div>");

        htmls.push("<div id='tpAuthTabBar' style='margin-bottom:12px'>");
        htmls.push("<button type='button' class='tpAuthTab' data-pane='signin'>Sign In</button>");
        htmls.push("<button type='button' class='tpAuthTab' data-pane='signup'>Create Account</button>");
        htmls.push("<button type='button' class='tpAuthTab' data-pane='reset'>Forgot Password</button>");
        htmls.push("</div>");

        htmls.push("<div id='tpAuthMsg'></div>");

        // sign in
        htmls.push("<div class='tpAuthPane' id='tpAuthPane_signin' style='display:none'>");
        htmls.push("<label>Email<input type='email' id='tpSignInEmail' class='form-control'></label>");
        htmls.push("<label>Password<input type='password' id='tpSignInPwd' class='form-control'></label>");
        htmls.push("<label style='font-weight:normal;margin-top:8px'><input type='checkbox' id='tpSignInRemember' style='width:auto'> Keep me signed in</label>");
        htmls.push("<button type='button' class='tpAuthSubmit ui-button ui-widget ui-corner-all' id='tpSignInBtn'>Sign In</button>");
        htmls.push("</div>");

        // sign up
        htmls.push("<div class='tpAuthPane' id='tpAuthPane_signup' style='display:none'>");
        htmls.push("<label>Name (optional)<input type='text' id='tpSignUpName' class='form-control'></label>");
        htmls.push("<label>Email<input type='email' id='tpSignUpEmail' class='form-control'></label>");
        htmls.push("<label>Password (at least 8 characters)<input type='password' id='tpSignUpPwd' class='form-control'></label>");
        htmls.push("<button type='button' class='tpAuthSubmit ui-button ui-widget ui-corner-all' id='tpSignUpBtn'>Create Account</button>");
        htmls.push("</div>");

        // reset
        htmls.push("<div class='tpAuthPane' id='tpAuthPane_reset' style='display:none'>");
        htmls.push("<p style='margin-top:4px'>Enter your email and we'll send a link to reset your password.</p>");
        htmls.push("<label>Email<input type='email' id='tpResetEmail' class='form-control'></label>");
        htmls.push("<button type='button' class='tpAuthSubmit ui-button ui-widget ui-corner-all' id='tpResetBtn'>Send reset link</button>");
        htmls.push("</div>");

        var buttons = [{ text: "Close", click: function() { $(this).dialog("close"); } }];
        showDialogBox(htmls, "Cell Browser Account", { width: 420, buttons: buttons });

        $(".tpAuthTab").click(function() { authShowTab($(this).data("pane")); });

        $("#tpSignInBtn").click(onSignInSubmit);
        $("#tpSignUpBtn").click(onSignUpSubmit);
        $("#tpResetBtn").click(onResetSubmit);

        // submit on Enter within any pane input
        $(".tpAuthPane input").keydown(function(e) {
            if (e.which === 13) {
                e.preventDefault();
                $(this).closest(".tpAuthPane").find(".tpAuthSubmit").click();
            }
        });

        authShowTab(initialTab || "signin");
        renderOAuthButtons();
    }

    function onSignInSubmit() {
        var email = $("#tpSignInEmail").val().trim();
        var pwd = $("#tpSignInPwd").val();
        if (!email || !pwd) { authMsg("Please enter your email and password."); return; }

        cbApiPost("/api/auth/login",
            { email: email, password: pwd, remember: $("#tpSignInRemember").is(":checked") },
            function(resp) {
                gCbUser = { loggedIn: true, email: resp.email, display_name: resp.display_name };
                refreshAuthUi();
                $("#tpDialog").dialog("close");
            },
            function(msg, status) {
                if (status === 403) {
                    // email not verified — offer to resend
                    authMsg(msg);
                    $("#tpAuthMsg").append(" <a href='#' id='tpResendVerify'>Resend verification email</a>");
                    $("#tpResendVerify").click(function(ev) {
                        ev.preventDefault();
                        cbApiPost("/api/auth/resend-verification", { email: email }, function() {
                            authMsg("Verification email sent. Please check your inbox.", true);
                        });
                    });
                } else {
                    authMsg(msg);
                }
            }
        );
    }

    function onSignUpSubmit() {
        var email = $("#tpSignUpEmail").val().trim();
        var pwd = $("#tpSignUpPwd").val();
        var name = $("#tpSignUpName").val().trim();
        if (!email) { authMsg("Please enter your email."); return; }
        if (pwd.length < 8) { authMsg("Password must be at least 8 characters."); return; }

        cbApiPost("/api/auth/signup",
            { email: email, password: pwd, display_name: name },
            function() {
                authMsg("Account created. Check your email for a verification link before signing in.", true);
                $(".tpAuthPane").hide();
            },
            function(msg) { authMsg(msg); }
        );
    }

    function onResetSubmit() {
        var email = $("#tpResetEmail").val().trim();
        if (!email) { authMsg("Please enter your email."); return; }
        cbApiPost("/api/auth/reset-request", { email: email }, function() {
            // server always returns ok to avoid leaking which emails are registered
            authMsg("If an account exists for that email, a reset link is on its way.", true);
        });
    }

    function parseAnnotationFile(rows) {
        /* parse the rows of an annotation file (see onExportAnnotationsClick) into a list of fields
         * {label, arr, valCounts}. Returns {error: message} or {fields: list} */
        if (rows.length < 2)
            return {error: "File has no data rows."};
        var header = rows[0];
        if (header[0] !== "cell_index")
            return {error: "First column must be 'cell_index'. Got: '" + header[0] + "'"};
        var fieldLabels = header.slice(1);
        if (fieldLabels.length === 0)
            return {error: "File must have at least one annotation column after 'cell_index'."};

        var cellCount = db.conf.sampleCount;
        var fields = [];
        for (var col = 0; col < fieldLabels.length; col++) {
            var label = fieldLabels[col].trim() || ("Imported field " + (col+1));
            var arr = new Array(cellCount).fill(0);
            var valIndex = {"No annotation": 0};
            var valCounts = [["No annotation", 0]];
            var nextIdx = 1;

            for (var r = 1; r < rows.length; r++) {
                var row = rows[r];
                var cellIdx = parseInt(row[0]);
                if (isNaN(cellIdx) || cellIdx < 0 || cellIdx >= cellCount) continue;
                var val = (row[col + 1] || "").trim();
                if (!val || val === "No annotation") { arr[cellIdx] = 0; continue; }
                if (!(val in valIndex)) {
                    valIndex[val] = nextIdx++;
                    valCounts.push([val, 0]);
                }
                arr[cellIdx] = valIndex[val];
            }
            // tally counts
            for (var i = 0; i < arr.length; i++)
                valCounts[arr[i]][1]++;
            fields.push({label: label, arr: arr, valCounts: valCounts});
        }
        return {fields: fields};
    }

    function uniqueCustomFieldLabel(label, takenLabels) {
        /* return label + " (imported)", or " (imported 2)" etc, a name that no custom field has yet */
        var newLabel = label + " (imported)";
        var n = 2;
        while (findCustomFieldByLabel(newLabel) || takenLabels.indexOf(newLabel)!==-1)
            newLabel = label + " (imported " + (n++) + ")";
        return newLabel;
    }

    function addImportedFields(fields) {
        /* add parsed fields, each {label, arr, valCounts, replace}. replace=true: a custom field
         * with the same label is removed first. Returns the name of the first new field. */
        var firstName = null;
        for (var k = 0; k < fields.length; k++) {
            var f = fields[k];
            if (f.replace) {
                db.conf.metaFields = db.getMetaFields().filter(function(mf) {
                    return !(mf.isCustom && mf.label === f.label);
                });
            }
            var metaInfo = {
                name: generateCustomFieldName(),
                label: f.label,
                type: "enum",
                arr: f.arr,
                ui: {shortLabels: f.valCounts.map(function(v) { return v[0]; })},
                valCounts: f.valCounts
            };
            db.addCustomMetaField(metaInfo);
            if (firstName===null)
                firstName = metaInfo.name;
        }
        saveCustomFieldsToStorage();
        rebuildMetaPanel();
        activateTab("meta");
        if (firstName!==null)
            colorByMetaField(firstName);
        return firstName;
    }

    function showImportChoiceDialog(fields, fileName) {
        /* let the user choose which fields of an annotation file to import. A field with the name
         * of an existing custom field is imported as a new field by default, or replaces it
         * only if the user chooses that. Without name clashes, everything is imported directly. */
        var clashCount = 0;
        for (var i = 0; i < fields.length; i++)
            if (findCustomFieldByLabel(fields[i].label))
                clashCount++;

        if (clashCount===0) {
            addImportedFields(fields);
            buildAnnotMgrTable(); // the manager dialog is still open
            return;
        }

        var htmls = [];
        htmls.push("<p>The file <b>"+htmlEscape(fileName)+"</b> has "+fields.length+" annotation field"+
            (fields.length===1 ? "" : "s")+". "+clashCount+" of them ha"+(clashCount===1 ? "s" : "ve")+
            " the same name as one of your custom annotation fields. Choose which fields to import and what to do "+
            "with the ones that you already have:</p>");
        htmls.push('<table style="width:100%;border-collapse:collapse">');
        htmls.push('<tr><th style="text-align:left;padding:4px">Import</th><th style="text-align:left;padding:4px">Field in the file</th>'+
            '<th style="text-align:left;padding:4px">Values</th><th style="text-align:left;padding:4px">Action</th></tr>');
        var taken = [];
        for (var i = 0; i < fields.length; i++) {
            var f = fields[i];
            var valCount = f.valCounts.length - 1; // without "No annotation"
            htmls.push('<tr style="border-top:1px solid #ddd">');
            htmls.push('<td style="padding:4px"><input type="checkbox" class="tpImportCheck" data-idx="'+i+'" checked></td>');
            htmls.push('<td style="padding:4px">'+htmlEscape(f.label)+'</td>');
            htmls.push('<td style="padding:4px;color:#888">'+valCount+' value'+(valCount===1 ? '' : 's')+'</td>');
            htmls.push('<td style="padding:4px">');
            if (findCustomFieldByLabel(f.label)) {
                var newLabel = uniqueCustomFieldLabel(f.label, taken);
                taken.push(newLabel);
                htmls.push('<select class="tpImportAction" data-idx="'+i+'" data-new-label="'+htmlEscape(newLabel)+'">');
                htmls.push('<option value="new" selected>Import as new field: '+htmlEscape(newLabel)+'</option>');
                htmls.push('<option value="replace">Replace my field '+htmlEscape(f.label)+'</option>');
                htmls.push('</select>');
            } else
                htmls.push('New field');
            htmls.push('</td></tr>');
        }
        htmls.push('</table>');

        var buttons = [
            {text: "Cancel", click: function() {
                $(this).dialog("close");
                onCustomAnnotationsManagerClick();
            }},
            {text: "Import", click: function() {
                var toAdd = [];
                $('.tpImportCheck').each(function() {
                    if (!this.checked)
                        return;
                    var idx = parseInt(this.getAttribute("data-idx"));
                    var f = fields[idx];
                    var actEl = $('.tpImportAction[data-idx="'+idx+'"]');
                    var label = f.label;
                    var replace = false;
                    if (actEl.length!==0) {
                        if (actEl.val()==="replace")
                            replace = true;
                        else
                            label = actEl.attr("data-new-label");
                    }
                    toAdd.push({label: label, arr: f.arr, valCounts: f.valCounts, replace: replace});
                });
                $(this).dialog("close");
                if (toAdd.length!==0)
                    addImportedFields(toAdd);
                onCustomAnnotationsManagerClick();
            }}
        ];
        showDialogBox(htmls, "Import custom annotations", {width: 700, height: 400, buttons: buttons});
    }

    function onRenameClustersClick() {
    /* Tools - Rename Clusters */
        var htmls = [];
        htmls.push("<p>Change labels below. To keep the old name, leave the 'New Name' cell empty. You cannot modify the 'Orig. Name' column.</p>");
        //htmls.push('<p>To rename a single cluster without this dialog: click onto it in the legend, then click its label.</p>');
        htmls.push('<div id="tpGrid" style="width:100%;height:500px;"></div>');
        var title = "Rename Clusters";
        var dlgHeight = window.innerHeight - 100;
        var dlgWidth = 650;

        var clusterField = db.conf.labelField;

	var data = [];

        var buttons = [

        { text: "Empty All",
          click : function() {
                for (var i = 0; i < data.length; i++) {
                    var row = data[i];
                    row["newName"] = "";
                    row["mouseOver"] = "";
                    row["color"] = "";
                }
                grid.invalidate();
            }
        } ,
        {
            text: "OK",
            click: function() {
                Slick.GlobalEditorLock.commitCurrentEdit(); // save currently edited cell to data

                var shortLabels = [];
                var longLabels = [];
                var colors = [];

                for (var i = 0; i < data.length; i++) {
                    var row = data[i];
                    if (row["newName"]===row["origName"])
                        shortLabels.push("");
                    else
                        shortLabels.push(row["newName"]);

                    longLabels.push(row["mouseOver"]);
                    colors.push(row["color"]);
                }

                var fieldMeta = {};

                if (!allEmpty(shortLabels))
                    fieldMeta["shortLabels"] = shortLabels;
                if (!allEmpty(longLabels))
                    fieldMeta["longLabels"] = longLabels;
                if (!allEmpty(colors))
                    fieldMeta["colors"] = colors;

                cartOverwrite(db, clusterField, fieldMeta);
                var metaInfo = db.findMetaInfo(clusterField);

                renderer.setLabels(metaInfo.ui.shortLabels);

                // only need to update the legend if the current field is shown
                if (gLegend.type==="meta" && gLegend.metaInfo.name===clusterField) {
                    //var shortLabels = findMetaInfo(clusterField).ui.shortLabels;
                    legendUpdateLabels(clusterField);
                    buildLegendBar();
                }

                $( this ).dialog( "close" );
                renderer.drawDots();
            }
        },

        ];

        showDialogBox(htmls, title, {showClose:true, height:dlgHeight, width:dlgWidth, buttons:buttons});

        var columns = [
        	{id: "origName", width:100, maxWidth: 200, name: "Orig. Name", field: "origName"},
        	{id: "newName", width:150, maxWidth: 200, name: "New Name", field: "newName", editor: Slick.Editors.Text},
        	{id: "mouseOver", width:200, maxWidth: 300, name: "Mouseover Label", field: "mouseOver", editor: Slick.Editors.Text},
        	//{id: "color", width: 80, maxWidth: 120, name: "Color Code", field: "color", editor: Slick.Editors.Text}
        ];

	var options = {
            editable: true,
	    enableCellNavigation: true,
	    enableColumnReorder: false,
            enableAddRow: true,
            //asyncEditorLoading: false,
            autoEdit: true
	};

        var metaInfo = db.findMetaInfo(clusterField);

        var fieldChanges = db.cart[clusterField] || {};

        var shortLabels = fieldChanges["shortLabels"];
        var longLabels = fieldChanges["longLabels"];
        var colors = fieldChanges["colors"];

        for (var i = 0; i < metaInfo.valCounts.length; i++) {
            var shortLabel = "";
            if (shortLabels)
                shortLabel = shortLabels[i];

            var longLabel = "";
            if (longLabels)
                longLabel = longLabels[i];

            var color = "";
            if (colors)
                color = colors[i];

            var valCount = metaInfo.valCounts[i];
            var valRow = {
                "origName":valCount[0],
                "newName": shortLabel,
                "mouseOver": longLabel,
                "color": color
                };
            data.push(valRow);
        }

	var grid = new Slick.Grid("#tpGrid", data, columns, options);
        grid.setSelectionModel(new Slick.CellSelectionModel());
        grid.onAddNewRow.subscribe(function (e, args) {
          var item = args.item;
          grid.invalidateRow(data.length);
          data.push(item);
          grid.updateRowCount();
          grid.render();
        });
    }

    function selectCellsById(cellIds, hasWildcards, onDone) {
        /* create a new selection from the cells given the cell IDs, call onDone when ready with missing IDs. */
        function onSearchDone(searchRes) {
            // little helper function
            var idxArr = searchRes[0];
            var notFoundIds = searchRes[1];

            renderer.selectSet(idxArr);
            renderer.drawDots();

            if (cellIds.length===1) {
                let cellId = cellIds[0];
                db.loadMetaForCell(cellId, function(ci) {
                    updateMetaBarOneCell(ci, cellCountBelow);
                }, onProgress);
            }

            if (onDone)
                onDone(notFoundIds);
        }

        db.loadFindCellIds(cellIds, onSearchDone, onProgressConsole, hasWildcards);
    }

    function onSelectByIdClick() {
        /* Edit - Find cells by ID */


        function onDone(notFoundIds) {
            if (notFoundIds.length!==0) {
                $('#tpNotFoundIds').text("Could not find these IDs: "+notFoundIds.join(", "));
                $('#tpNotFoundHint').text("Please fix them and click the OK button to try again.");
            } else
                $( "#tpDialog" ).dialog( "close" );
        }

        var dlgHeight = 500;
        var dlgWidth = 500;
        var htmls = [];
        var buttons =
        [
            {
            text:"OK",
            click : function() {
                var idListStr = $("#tpIdList").val();
                idListStr = idListStr.trim().replace(/\r\n/g,"\n");
                var idList = idListStr.split("\n");
                var re = new RegExp("\\*");

                var hasWildcards = $("#tpHasWildcard")[0].checked;
                selectCellsById(idList, hasWildcards, onDone);
                }
            }
        ];

        htmls.push("<textarea id='tpIdList' style='height:320px;width:400px;display:block'>");
        htmls.push("</textarea><div id='tpNotFoundIds'></div><div id='tpNotFoundHint'></div>");
        htmls.push("<input id='tpHasWildcard' type='checkbox' style='margin-right: 10px' /> Allow RegEx search, e.g. enter '^TH' to find all IDs that <br>start with 'TH' or '-1$' to find all IDs that end with '-1'");
        var title = "Paste a list of IDs (one per line) to select "+gSampleDesc+"s";
        showDialogBox(htmls, title, {showClose:true, height:dlgHeight, width:dlgWidth, buttons:buttons});
    }

    function onExportIdsClick() {
        /* Edit - Export cell IDs */
        var selCells = renderer.getSelection();

        function buildExportDialog(idList) {
            /* callback when cellIds have arrived */
            var dlgHeight = 500;

            var htmls = [];
            if (selCells.length===0)
                htmls.push("Shown below are the identifiers of all "+idList.length+" cells in the dataset.<p><p>");

            var idListEnc = encodeURIComponent(idList.join("\n"));
            htmls.push("<textarea style='height:320px;width:350px;display:block'>");
            htmls.push(idList.join("\n"));
            htmls.push("</textarea>");

            var buttons =
            [
                {
                    text:"Download as file",
                    click : function() {
                        var blob = new Blob([idList.join("\n")], {type: "text/plain;charset=utf-8"});
                        saveAs(blob, "identifiers.txt");
                    },
                },
                {
                    text:"Copy to clipboard",
                    click :function() {
                        $("textarea").select();
                        document.execCommand('copy');
                        $( this ).dialog( "close" );
                    }
                }
            ];

            let title = "List of "+idList.length+" selected IDs";
            if (selCells.length===0)
                title = "No cells selected";

            showDialogBox(htmls, title,
                {showClose:true, height:dlgHeight, width:500, buttons:buttons}
                );
        }

        db.loadCellIds(selCells, buildExportDialog);
    }


    function onAboutClick() {
        /* user clicked on help > about */
        var dlgHeight = 500;

        var htmls = [];
        var title = "UCSC Cell Browser";

        htmls.push("<p><b>Version:</b> "+gVersion+"</p>");
        htmls.push("<p><b>Written by:</b> Maximilian Haeussler, Nikolay Markov (U Northwestern), Brian Raney, Lucas Seninge</p>");
        htmls.push("<p><b>Testing / User interface / Documentation / Data import / User support:</b> Matt Speir, Brittney Wick</p>");
        htmls.push("<p><b>Code contributions by:</b> Pablo Moreno (EBI, UK)</p>");
        htmls.push("<p><b>Documentation:</b> <a class='link' target=_blank href='https://cellbrowser.readthedocs.io/'>Readthedocs</a></p>");
        htmls.push("<p><b>Github Repo: </b><a class='link' target=_blank href='https://github.com/maximilianh/cellBrowser/'>cellBrowser</a></p>");
        htmls.push("<p><b>Paper: </b><a class='link' target=_blank href='https://academic.oup.com/bioinformatics/advance-article/doi/10.1093/bioinformatics/btab503/6318386'>Speir et al, Bioinformatics 2021, DOI:10.1093/bioinformatics/btab503/6318386</a></p>");

        showDialogBox(htmls, title, {showClose:true, height:dlgHeight, width:500});
    }

    function buildMenuBar() {
        /* draw the menubar at the top */
       var htmls = [];
       htmls.push("<div style='width:"+menuBarHeight+"px' id='tpMenuBar'>");
       htmls.push('<nav class="navbar navbar-default navbar-xs">');

       htmls.push('<div class="container-fluid">');

         htmls.push('<div class="navbar-header">');
           htmls.push('<a class="navbar-brand" href="#">'+gTitle+'</a>');
         htmls.push('</div>');

         htmls.push('<ul class="nav navbar-nav">');

         htmls.push('<li class="dropdown">');
           htmls.push('<a href="#" class="dropdown-toggle" data-toggle="dropdown" data-submenu role="button" aria-haspopup="true" aria-expanded="false">File</a>');
           htmls.push('<ul class="dropdown-menu">');
             htmls.push('<li><a href="#" id="tpOpenDatasetLink" class="dropmenu-item"><span class="dropmenu-item-label">Open dataset...</span><span class="dropmenu-item-content">o</span></a></li>');
             //htmls.push('<li class="dropdown-submenu"><a tabindex="0" href="#">Download Data</a>');
               //htmls.push('<ul class="dropdown-menu" id="tpDownloadMenu">');
                 //htmls.push('<li><a href="#" id="tpDownload_matrix">Gene Expression Matrix</a></li>');
                 //htmls.push('<li><a href="#" id="tpDownload_meta">Cell Metadata</a></li>');
                 //htmls.push('<li><a href="#" id="tpDownload_coords">Visible coordinates</a></li>');
               //htmls.push('</ul>'); // Download sub-menu
             htmls.push('<li><a href="#" id="tpSaveImage">Download bitmap image (PNG)</a></li>');
             htmls.push('<li><a href="#" id="tpSaveImageSvg">Download vector image (SVG)</a></li>');
             htmls.push('</li>');   // sub-menu container

           htmls.push('</ul>'); // File menu
         htmls.push('</li>'); // File dropdown

         htmls.push('<li class="dropdown">');
         htmls.push('<a href="#" class="dropdown-toggle" data-toggle="dropdown" data-submenu role="button" aria-haspopup="true" aria-expanded="false">Edit</a>');
         htmls.push('<ul class="dropdown-menu">');
         htmls.push('<li><a id="tpSelectAll" href="#" class="dropmenu-item"><span class="dropmenu-item-label">Select all visible</span><span class="dropmenu-item-content">s a</span></a></li>');
         htmls.push('<li><a id="tpSelectNone" href="#" class="dropmenu-item"><span class="dropmenu-item-label">Select none</span><span class="dropmenu-item-content">s n</span></a></li>');
         htmls.push('<li><a id="tpSelectInvert" href="#" class="dropmenu-item"><span class="dropmenu-item-label">Invert selection</span><span class="dropmenu-item-content">s i</span></a></li>');
         htmls.push('<li><a id="tpSelectName" href="#" class="dropmenu-item"><span class="dropmenu-item-label">Name selection...</span><span class="dropmenu-item-content">s s</span></a></li>');
         // removed 2026-12: the custom annotations dialog is under Tools only
         //htmls.push('<li><a id="tpEditCustomAnnotsMgr" href="#" class="dropmenu-item"><span class="dropmenu-item-label">Manage Custom Annotations...</span><span class="dropmenu-item-content">c a</span></a></li>');
         htmls.push('<li><a id="tpExportIds" href="#">Export selected...</a></li>');
         htmls.push('<li><a id="tpSelectComplex" href="#" class="dropmenu-item"><span class="dropmenu-item-label">Find cells...</span><span class="dropmenu-item-content">f c</span></a></li>');
         //htmls.push('<li><a id="tpMark" href="#"><span class="dropmenu-item-label">Mark selected</span><span class="dropmenu-item-content">h m</span></a></li>');
         //htmls.push('<li><a id="tpMarkClear" href="#"><span class="dropmenu-item-label">Clear marks</span><span class="dropmenu-item-content">c m</span></a></li>');
         htmls.push('<li><a id="tpSelectById" href="#" class="dropmenu-item">Find by ID...<span class="dropmenu-item-content">f i</span></a></li>');
         htmls.push('</ul>'); // View dropdown
         htmls.push('</li>'); // View dropdown

         htmls.push('<li class="dropdown">');
         htmls.push('<a href="#" class="dropdown-toggle" data-toggle="dropdown" data-submenu role="button" aria-haspopup="true" aria-expanded="false">View</a>');
         htmls.push('<ul class="dropdown-menu">');

         htmls.push('<li><a href="#" id="tpZoomPlus" class="dropmenu-item"><span class="dropmenu-item-label">Zoom in</span><span class="dropmenu-item-content">+</span></a></li>');
         htmls.push('<li><a href="#" id="tpZoomMinus" class="dropmenu-item"><span class="dropmenu-item-label">Zoom out</span><span class="dropmenu-item-content">-</span></a></li>');
         htmls.push('<li><a href="#" id="tpZoom100Menu" class="dropmenu-item"><span class="dropmenu-item-label">Zoom 100%</span><span class="dropmenu-item-content">space</span></a></li>');
         htmls.push('<li><a href="#" id="tpSplitMenu" class="dropmenu-item"><span id="tpSplitMenuEntry" class="dropmenu-item-label">Split screen</span><span class="dropmenu-item-content">t</span></a></li>');
         htmls.push('<li><a href="#" id="tpHeatMenu" class="dropmenu-item"><span id="tpHeatMenuEntry" class="dropmenu-item-label">Toggle Heatmap</span><span class="dropmenu-item-content">h</span></a></li>');

         htmls.push('<li><hr class="half-rule"></li>');

         //htmls.push('<li><a href="#" id="tpOnlySelectedButton">Show only selected</a></li>');
         //htmls.push('<li><a href="#" id="tpFilterButton">Hide selected '+gSampleDesc+'s</a></li>');
         //htmls.push('<li><a href="#" id="tpShowAllButton">Show all '+gSampleDesc+'</a></li>');
         htmls.push('<li><a href="#" id="tpHideShowLabels" class="dropmenu-item"><span id="tpHideMenuEntry">Hide labels</span><span class="dropmenu-item-content">c l</span></a></li>');
         htmls.push(`<li><a href="#" id="tpToggleDarkMode"><span id="tpDarkMenuEntry">Enable ${lightMode === 1 ? "Dark" : "Light"} Mode</span><span class="dropmenu-item-content"></span></a></li>`);
         
         htmls.push('</ul>'); // View dropdown-menu
         htmls.push('</li>'); // View dropdown container

         htmls.push('<li class="dropdown">');
         htmls.push('<a href="#" class="dropdown-toggle" data-toggle="dropdown" data-submenu role="button" aria-haspopup="true" aria-expanded="false">Tools</a>');
         htmls.push('<ul class="dropdown-menu">');
         //htmls.push('<li><a href="#" id="tpRenameClusters">Rename clusters...<span class="dropmenu-item-content"></span></a></li>');
         htmls.push('<li><a href="#" id="tpCustomAnnotsMgr" class="dropmenu-item"><span class="dropmenu-item-label">Manage Custom Annotations...</span><span class="dropmenu-item-content">c a</span></a></li>');
         if (cbDeEnabled())
             htmls.push('<li><a href="#" id="tpDeMenu" class="dropmenu-item"><span class="dropmenu-item-label" style="font-weight:600">Differential expression&hellip;</span><span class="dropmenu-item-content"><span style="font-size:9px;font-weight:600;letter-spacing:0.08em;color:#337ab7;border:1px solid #cfe0f0;border-radius:3px;padding:1px 4px">NEW</span></span></a></li>');
         //htmls.push('<li><a href="#" id="tpCluster">Run clustering...<span class="dropmenu-item-content"></span></a></li>');
         htmls.push('<li class="disabled"><a href="#" id="tpSetBackground">Set as background cells<span class="dropmenu-item-content">b s</span></a></li>');
         htmls.push('<li class="disabled"><a href="#" id="tpResetBackground">Reset background cells<span class="dropmenu-item-content">b r</span></a></li>');
         htmls.push('</ul>'); // Tools dropdown-menu
         htmls.push('</li>'); // Tools dropdown container


         htmls.push('<li class="dropdown">');
         htmls.push('<a href="#" class="dropdown-toggle" data-toggle="dropdown" data-submenu role="button" aria-haspopup="true" aria-expanded="false">Help</a>');
         htmls.push('<ul class="dropdown-menu">');
         htmls.push('<li><a href="#" id="tpAboutButton">About</a></li>');
         htmls.push('<li><a href="https://cellbrowser.readthedocs.io/en/master/interface.html" target=_blank id="tpQuickstartButton">How to use this website</a></li>');
         htmls.push('<li><a href="#" id="tpTutorialButton">Interactive Tutorial</a></li>');
         htmls.push('<li><a href="#" id="tpKeyboardShortcuts" class="dropmenu-item"><span class="dropmenu-item-label">Keyboard Shortcuts</span><span class="dropmenu-item-content">?</span></a></li>');
         htmls.push('<li><a target=_blank href="https://cells-submit.gi.ucsc.edu" id="tpSubmitButton">Upload your own data</a></li>');
         htmls.push('<li><a target=_blank href="https://github.com/ucscGenomeBrowser/cellBrowser#readme" id="tpGithubButton">Setup your own cell browser</a></li>');
         htmls.push('</ul>'); // Help dropdown-menu
         htmls.push('</li>'); // Help dropdown container

       htmls.push('</ul>'); // navbar-nav

       // account menu, right-aligned. Only shown when the login feature is
       // enabled in cb.conf (showLogin); otherwise the account system is hidden
       // entirely. Contents are filled in by refreshAuthUi() once the login
       // state is known; default shows "Sign in".
       if (cbLoginEnabled()) {
           htmls.push('<ul class="nav navbar-nav navbar-right">');
           htmls.push('<li id="tpAccountMenu" class="dropdown">');
           htmls.push('<a href="#" class="dropdown-toggle" data-toggle="dropdown" data-submenu role="button" aria-haspopup="true" aria-expanded="false"><span id="tpAccountLabel">Sign in</span></a>');
           htmls.push('<ul class="dropdown-menu" id="tpAccountDropdown">');
           htmls.push('<li><a href="#" id="tpSignInLink">Sign in / Create account&hellip;</a></li>');
           htmls.push('</ul>'); // account dropdown-menu
           htmls.push('</li>'); // account dropdown container
           htmls.push('</ul>'); // navbar-right
       }

       htmls.push('</div>'); // container
       htmls.push('</nav>'); // navbar
       htmls.push('</div>'); // tpMenuBar

       $(document.body).append(htmls.join(""));

       $('#tpTransMenu li a').click( onTransClick );
       $('#tpSizeMenu li a').click( onSizeClick );
       //$('#tpFilterButton').click( onHideSelectedClick );
       //$('#tpOnlySelectedButton').click( onShowOnlySelectedClick );
       $('#tpZoom100Menu').click( onZoom100Click );
       $('#tpSplitMenu').click( onSplitClick );
       $('#tpHeatMenu').click( onHeatClick );
       $('#tpZoomPlus').click( onZoomInClick );
       $('#tpZoomMinus').click( onZoomOutClick );
       //$('#tpShowAllButton').click( onShowAllClick );
       $('#tpHideShowLabels').click( onHideShowLabelsClick );
       $('#tpToggleDarkMode').click( onToggleDarkModeClick );
       $('#tpExportIds').click( onExportIdsClick );
       $('#tpSelectById').click( onSelectByIdClick );
       $('#tpMark').click( onMarkClick );
       $('#tpMarkClear').click( onMarkClearClick );
       $('#tpTutorialButton').click( function()  { showIntro(false); } );
       $('#tpAboutButton').click( onAboutClick );
       $('#tpKeyboardShortcuts').click( onKeyboardShortcutsClick );
       $('#tpOpenDatasetLink').click( openCurrentDataset );
       $('#tpSaveImage').click( onSaveAsClick );
       $('#tpSaveImageSvg').click( onSaveAsSvgClick );
       $('#tpSelectAll').click( onSelectAllClick );
       $('#tpSelectNone').click( onSelectNoneClick );
       $('#tpSelectInvert').click( onSelectInvertClick );
       $('#tpSelectName').click( onSelectNameClick );
       $('#tpSelectComplex').click( onFindCellsClick );


       // account menu. The dropdown items are rebuilt by refreshAuthUi(), so
       // these are delegated handlers rather than direct binds. Only wired up
       // when the login feature is enabled (the menu is not in the DOM otherwise).
       if (cbLoginEnabled()) {
           $('#tpAccountMenu').on('click', '#tpSignInLink', function(ev) { ev.preventDefault(); showLoginDialog("signin"); });
           $('#tpAccountMenu').on('click', '#tpSignOutLink', function(ev) { ev.preventDefault(); cbSignOut(); });
           $('#tpAccountMenu').on('click', '#tpLinkedSignInsLink', function(ev) { ev.preventDefault(); showLinkedSignInsDialog(); });
           refreshAuthUi();  // reflect whatever we already know; checkLoginState() refines it
       }

       $('#tpRenameClusters').click( onRenameClustersClick );
       $('#tpCustomAnnotsMgr').click( onCustomAnnotationsManagerClick );
       //$('#tpEditCustomAnnotsMgr').click( onCustomAnnotationsManagerClick );
       $('#tpDeMenu').click( function(ev) { ev.preventDefault(); deOpen(); } );
       $('#tpSetBackground').click( onBackgroudSetClick );
       $('#tpResetBackground').click( onBackgroudResetClick );
       //$('#tpCluster').click( onRunClusteringClick );

       // This version is more like OSX/Windows:
       // - menus only open when you click on them
       // - once you have clicked, they start to open on hover
       // - a click anywhere else will stop the hovering
       var doHover = false;
        $(".nav > .dropdown").click(function(){
                doHover = !doHover;
                return true;
            });
        $(".nav > .dropdown").hover(
            function(event) {
                if (doHover) {
                    $(".dropdown-submenu").removeClass("open");
                    $(".dropdown").removeClass("open");
                    $(this).addClass('open');
                }
            });

       $(document).click ( function() { doHover= false; });

       // when user releases the mouse outside the canvas, remove the zooming marquee
       $(document).mouseup ( function(ev) { if (ev.target.nodeName!=="canvas" && renderer) { renderer.resetMarquee(); }} );

       $('[data-submenu]').submenupicker();

    }

    function resizeDivs(skipRenderer) {
       /* resize all divs and the renderer to current window size */
       var rendererLeft = metaBarWidth+metaBarMargin;
       var rendererHeight  = window.innerHeight - menuBarHeight - toolBarHeight;

       var rendererWidth = window.innerWidth - legendBarWidth - rendererLeft;
       var legendBarLeft = rendererWidth+metaBarMargin+metaBarWidth;

       //var heatWidth, heatHeight;
       //if (db && db.heatmap) {
            //heatWidth = rendererWidth;
            //heatHeight = db.heatmap.height;
            //rendererHeight = rendererHeight - heatHeight;
            //db.heatmap.setSize(heatWidth, heatHeight);
            //let heatTop = window.innerHeight - heatHeight;
            //db.heatmap.div.style.top = heatTop+"px";
            //db.heatmap.draw();
       //}

       $("#tpToolBar").css("width", rendererWidth+"px");
       fitToolBar();

       $("#tpToolBar").css("height", toolBarHeight+"px");
       $("#tpLeftSidebar").css("height", (window.innerHeight - menuBarHeight)+"px");

       // when this is run the first time, these elements don't exist yet.
       // Note that the whole concept of forcing these DIVs to go up to the screen size is strange, but
       // I have not found a way in CSS to make them go to the end of the screen. They need to have a fixed size,
       // as otherwise the scroll bars of tpLegendBar and tpMetaPanel won't appear
       if ($('#tpMetaPanel').length!==0)
           $("#tpMetaPanel").css("height", (window.innerHeight - $('#tpMetaPanel').offset().top)+"px");
       if ($('#tpLegendRows').length!==0)
           $("#tpLegendBar").css("height", (window.innerHeight - $('#tpLegendBar').offset().top)+"px");
       $('#tpLegendBar').css('left', legendBarLeft+"px");

       if (skipRenderer!==true)
           renderer.setSize(rendererWidth, rendererHeight, true);

    }

    var progressUrls = {};

    function onProgressConsole(ev) {
        //if(DEBUG) console.log(ev);
    }

    function onProgress(ev) {
        /* update progress bars. The DOM elements of these were added in maxPlot (not optimal?)  */
        if(DEBUG) console.log(ev);
        if (ev.text!==undefined) {
            // image loaders just show a little watermark. When done (empty text), put back the
            // split screen panel title that the loading message replaced, if there is one
            if (ev.text==="" && renderer.isSplit() && gLegend && gLegend.type)
                buildWatermark(renderer);
            else
                renderer.setWatermark(ev.text);
            return;
        }

        var url = null;
        var domEl = ev.currentTarget;
        if (domEl)
            url = domEl.responseURL;
        else
            url = ev.src; // when loading an image, we're getting the <img> domEl, not sure why no event

        url = url.split("?")[0]; // strip off the md5 checksum

        if (url.search("exprMatrix.bin")!==-1) // never show progress bar for single gene vector requests
            return;

        var progressRowIdx = progressUrls[url]; // there can be multiple progress bars
        if (progressRowIdx===undefined) {
            // if there is none yet, find the first free index
            progressRowIdx = 0;
            for (var oldUrl in progressUrls) {
                progressRowIdx = Math.max(progressRowIdx, progressUrls[oldUrl]);

            }
            progressRowIdx++;
            progressUrls[url] = progressRowIdx;
        }

        var label = url;
        if (url.endsWith("coords.bin") || url.endsWith("coords.bin.gz"))
            label = "Loading Coordinates";
        else if (url.endsWith(".bin"))
            label = "Loading cell annotations";

        var labelId = "#mpProgressLabel"+progressRowIdx;
        $(labelId).html(label);

        var percent = Math.round(100 * (ev.loaded / ev.total));

        if (percent>=99) {
            $("#mpProgress"+progressRowIdx).css("width", percent+"%");
            $("#mpProgress"+progressRowIdx).show(0);
            //progressUrls.splice(index, 1);
            delete progressUrls[url];
            $("#mpProgressDiv"+progressRowIdx).css("display", "none");
        }
        else {
            $("#mpProgress"+progressRowIdx).css("width", percent+"%");
            $("#mpProgressDiv"+progressRowIdx).css("display", "inherit");
        }
    }


    function getActiveColorField() {
        /* return the current field that is used for coloring the UMAP */
        // XX Probably should use db.conf.activeColorField here! - a recent addition
        let fieldName = getVar("meta");
        if (fieldName===undefined)
            fieldName = db.getDefaultColorField();
        return fieldName;
    }

    function layoutShowsLabels(coordIdx) {
        /* a layout's own showLabels setting wins over the dataset-wide one. Labels are on if neither is set. */
        var coordInfo = db.conf.coords[coordIdx];
        if (coordInfo && coordInfo.showLabels!==undefined)
            return coordInfo.showLabels;
        return db.conf.showLabels!==false;
    }

    function getActiveLabelField() {
        /* return default label field or from URL */
        let fieldName = getVar("label");
        if (fieldName!==undefined && !db.findMetaInfo(fieldName))
            fieldName = undefined; // a field that this dataset does not have: use the default
        //if (fieldName===undefined)
            //fieldName = renderer.getLabelField();
        if (fieldName===undefined && !layoutShowsLabels(parseInt(getVar("layout", "0"))))
            fieldName = null;
        if (fieldName===undefined)
            fieldName = db.conf.labelField;
        if (fieldName===undefined)
            fieldName = null;
        return fieldName;
    }
    
    function colorByMetaField(fieldName, doneLoad) {
        /* load the meta data for a field, setup the colors, send it all to the renderer and call doneLoad. if doneLoad is undefined, redraw everything  */

        function onMetaArrLoaded(metaArr, metaInfo) {
            gLegend = buildLegendForMeta(metaInfo);
            buildLegendBar();
            var renderColors = legendGetColors(gLegend.rows);
            renderer.setColors(renderColors);
            renderer.setColorArr(metaArr);
            buildWatermark(); // if we're in split mode
            metaInfo.arr = metaArr;

            if (gLegend.rows.length > gFlipbookMin)
                renderer.showFlipbook();
            else
                renderer.hideFlipbook();

            doneLoad();
        }

       if (doneLoad===undefined)
           doneLoad = function() { renderer.drawDots(); };

       if (fieldName===null || fieldName===undefined) {
           // obscure hacky option: you can set the default color field to "None"
           // so there is no coloring at all on startup
           colorByNothing();
           doneLoad();
           return;
       }

       var metaInfo  = db.findMetaInfo(fieldName);
       if(DEBUG) console.log("Color by meta field "+fieldName);

       // cbData always keeps the most recent expression array. Reset it now.
       if (db.lastExprArr)
           delete db.lastExprArr;

       var defaultMetaField = db.getDefaultColorField();

       if (defaultMetaField===null)
           return null;

       // internal field names cannot contain non-alpha chars, so tolerate user errors here
       // otherwise display an error message
       if (metaInfo === null && fieldName!==undefined) {
           metaInfo = db.findMetaInfo(fieldName.replace(/[^0-9a-z]/gi, ''));
           if (metaInfo === null) {
               alert("The field "+fieldName+" does not exist in the sample/cell annotations. Cannot color on it.");
               metaInfo = db.findMetaInfo(defaultMetaField);
           }
       }

       // when there are no umap at all, then a unique field can make sense for coloring, e.g. heatmaps
       if (db.conf.coords.length!==0) {
           if (metaInfo.type==="uniqueString") {
               warn("This field contains a unique identifier. You cannot color on such a field. However, you can search for values in this field using 'Edit > Find by ID'.");
               return null;
           }

           if (metaInfo.diffValCount > MAXCOLORCOUNT && metaInfo.type==="enum") {
               warn("This field has "+metaInfo.diffValCount+" different values. Coloring on a field that has more than "+MAXCOLORCOUNT+" different values is not supported.");
               return null;
           }
        }

        if (fieldName===defaultMetaField)
           changeUrl({"meta":null, "gene":null});
        else
           changeUrl({"meta":fieldName, "gene":null});

        db.conf.activeColorField = fieldName;

        if (metaInfo.arr) // eg custom fields
            onMetaArrLoaded(metaInfo.arr, metaInfo);
        else
            db.loadMetaVec(metaInfo, onMetaArrLoaded, onProgress, {}, db.conf.binStrategy);


       changeUrl({"pal":null});
       // clear the gene search box
       selectizeClear('tpGeneCombo');
    }

    function activateTab(name) {
        /* activate a tab on the left side */
        var idx = 0;
        if (name==="gene")
            idx = 1;
        if (name==="layout")
            idx = 2;

        $( "#tpLeftTabs" ).tabs( "option", "active", idx );
    }

    function doLog2(arr) {
        /* take log2(x+1) for all values in array and return the result */
        var arr2 = new Float64Array(arr.length);
        for (var i = 0; i < arr.length; i++) {
            arr2.push(Math.log2(arr[i]+1));
        }
        return arr2;
    }

    function splitExprByMeta(metaArr, metaCountSize, exprArr) {
        /* split expression values by meta annotation, return array metaIdx -> array of expression values  */
        var metaValToExprArr = [];
        // initialize result array
        for (var i=0; i < metaCountSize; i++) {
            metaValToExprArr.push([]);
        }

        let exprMax = exprArr[0];
        let exprMin = exprArr[0];

        for (var i=0; i < exprArr.length; i++) {
            var exprVal = exprArr[i];
            var metaVal = metaArr[i];
            metaValToExprArr[metaVal].push(exprVal);
            exprMax = Math.max(exprMax, exprVal);
            //if (exprMax > 50)
                //exprMax = Math.round(exprMax);
            exprMin = Math.min(exprMin, exprVal);

        }
        return [metaValToExprArr, exprMin, exprMax];
    }

    function splitExprByMetaMasked(metaArr, metaCountSize, exprArr, cellMask) {
        /* like splitExprByMeta but skips cells where cellMask[i] === 0 */
        var metaValToExprArr = [];
        for (var i=0; i < metaCountSize; i++) {
            metaValToExprArr.push([]);
        }
        let exprMax = -Infinity;
        let exprMin = Infinity;
        for (var i=0; i < exprArr.length; i++) {
            if (cellMask[i] === 0) continue;
            var exprVal = exprArr[i];
            var metaVal = metaArr[i];
            metaValToExprArr[metaVal].push(exprVal);
            if (exprVal > exprMax) exprMax = exprVal;
            if (exprVal < exprMin) exprMin = exprVal;
        }
        if (exprMax === -Infinity) { exprMax = 0; exprMin = 0; }
        return [metaValToExprArr, exprMin, exprMax];
    }

    function splitExprByMetaSelected(exprVec, splitArr, selCells) {
        /* split the expression vector into two vectors. splitArr is an array with 0/1, indicates where values go.
         * if selCells is not null, restrict the splitting to just indices in selCells.
         * Returns array of the two arrays.
         * */
        if(DEBUG) console.time("findCellsWithMeta");
        if (exprVec.length!==splitArr.length) {
            warn("internal error - splitExprByMetaSelected: exprVec has diff length from splitArr");
        }

        var arr1 = [];
        var arr2 = [];

        // code duplication, not very elegant, but avoids creating an array just for the indices
        if (selCells.length===0)
            // the version if no cells are selected
            for (var cellIdx = 0; cellIdx < exprVec.length; cellIdx++) {
                var val = exprVec[cellIdx];
                if (splitArr[cellIdx]===0)
                    arr1.push(val);
                else
                    arr2.push(val);
            }
        else
            // the version with a cell selection
            for (var i = 0; i < selCells.length; i++) {
                let cellIdx = selCells[i];
                let val = exprVec[cellIdx];
                if (splitArr[cellIdx]===0)
                    arr1.push(val);
                else
                    arr2.push(val);
            }

        if (db.conf.violinDoLog2) {
            if(DEBUG) console.time("log2");
            arr1 = doLog2(arr1);
            arr2 = doLog2(arr2);
            if(DEBUG) console.timeEnd("log2");
        }

        if(DEBUG) console.timeEnd("findCellsWithMeta");
        return [arr1, arr2];
    }

    function splitExpr(exprVec, selCells) {
        /* split the expression vector into two vectors, one for selected and one for unselected cells */
        if(DEBUG) console.time("splitExpr");
        var selMap = {};
        for (var i = 0; i < selCells.length; i++) {
            selMap[selCells[i]] = null;
        }

        var sel = [];
        var unsel = [];
        for (i = 0; i < exprVec.length; i++) {
            if (i in selMap)
                sel.push(exprVec[i]);
            else
                unsel.push(exprVec[i]);
        }

        if(DEBUG) console.timeEnd("splitExpr");
        return [sel, unsel];
    }

    function log2All(arr) {
	/* take log2(x+1 of all subarrays */
	return arr.map(subArr => 
	    subArr.map(num => Math.log2(num + 1))
	);
    }

    function getViolinWorkerUrl() {
        /* Derive violinWorker.js URL from the cellBrowser.js script tag so
         * it works regardless of the deployment path. */
        var scripts = document.getElementsByTagName('script');
        for (var i = 0; i < scripts.length; i++) {
            var src = scripts[i].src;
            if (src && src.indexOf('cellBrowser.js') !== -1)
                return src.replace(/cellBrowser\.js.*$/, 'violinWorker.js');
        }
        return 'js/violinWorker.js'; // fallback
    }

    function buildViolinFromValues(labelList, dataList) {
        /* Dispatch expression data to a Web Worker for off-thread violin
         * statistics computation. Renders via drawViolinCanvas when done. */

        var doLog2 = db.conf.matrixArrType && db.conf.matrixArrType.includes("int");

        var yLabel = null;
        if (db.conf.unit === undefined && db.conf.matrixArrType === "Uint32")
            yLabel = "read/UMI count";
        if (db.conf.unit !== undefined)
            yLabel = db.conf.unit;
        if (doLog2)
            yLabel = "log2(" + (yLabel || "count") + " + 1)";

        /* Convert each dataList entry to a transferable Float32Array.
         * If the entry is already a Float32Array (e.g. sliced exprVec),
         * .slice() is a fast typed memcpy. Regular JS arrays use the
         * Float32Array constructor, also O(n) but no per-element boxing. */
        var arrays = dataList.map(function(arr) {
            return (arr instanceof Float32Array) ? arr.slice() : new Float32Array(arr);
        });

        /* Show a lightweight "computing..." message while the worker runs */
        var canvas = getById("tpViolinCanvas");
        if (canvas) {
            var rect = canvas.getBoundingClientRect();
            var w = Math.round(rect.width)  || 200;
            var h = Math.round(rect.height) || 220;
            canvas.width  = w;
            canvas.height = h;
            var ctx = canvas.getContext("2d");
            ctx.clearRect(0, 0, w, h);
            ctx.fillStyle = "#999";
            ctx.font = "12px sans-serif";
            ctx.textAlign = "center";
            ctx.fillText("Computing violin plot...", w / 2, h / 2);
        }

        var reqId = ++gViolinReqId;
        var transferList = arrays.map(function(a) { return a.buffer; });

        function postToWorker() {
            gViolinWorker.onmessage = function(e) {
                if (e.data.reqId !== gViolinReqId) return;
                if(DEBUG) console.time("violinDraw");
                drawViolinCanvas("tpViolinCanvas", e.data.results, e.data.labels, yLabel);
                if(DEBUG) console.timeEnd("violinDraw");
            };
            gViolinWorker.postMessage(
                { arrays: arrays, labels: labelList, doLog2: doLog2, reqId: reqId },
                transferList
            );
        }

        /* Lazy-init via fetch→blob so the worker is always same-origin,
         * bypassing the Cross-Origin-Embedder-Policy: require-corp restriction. */
        if (gViolinWorker !== null) {
            postToWorker();
        } else {
            fetch(getViolinWorkerUrl())
                .then(function(r) { return r.blob(); })
                .then(function(blob) {
                    gViolinWorker = new Worker(URL.createObjectURL(blob));
                    postToWorker();
                })
                .catch(function(err) {
                    console.warn("violinWorker could not be loaded, violin plots disabled:", err);
                });
        }
    }

    function drawViolinCanvas(canvasId, results, labels, yLabel) {
        /* Custom canvas renderer for violin plots from precomputed stats.
         * results: array of {q1,q3,median,whiskerLow,whiskerHigh,minVal,maxVal,
         *                    densityX,densityY,n}
         * labels:  array of label strings (may contain \n)
         */
        var canvas = getById(canvasId);
        if (!canvas) return;

        var nViolins = results.length;
        if (nViolins === 0) return;

        /* getBoundingClientRect gives the true rendered CSS size, unaffected
         * by padding on the canvas element itself. Fall back to sensible
         * defaults if the element hasn't been laid out yet. */
        var rect = canvas.getBoundingClientRect();
        var w = Math.round(rect.width)  || 200;
        var h = Math.round(rect.height) || 220;
        canvas.width  = w;
        canvas.height = h;

        var ctx = canvas.getContext("2d");
        ctx.clearRect(0, 0, w, h);

        /* Layout constants */
        var padL   = yLabel ? 46 : 32;
        var padR   = 6;
        var padT   = 10;
        var padB   = 42;           /* room for x-axis labels */
        var plotW  = w - padL - padR;
        var plotH  = h - padT - padB;

        /* Global y-range across all violins */
        var globalMin =  Infinity;
        var globalMax = -Infinity;
        for (var v = 0; v < nViolins; v++) {
            if (results[v].minVal < globalMin) globalMin = results[v].minVal;
            if (results[v].maxVal > globalMax) globalMax = results[v].maxVal;
        }
        var yRange = globalMax - globalMin || 1;

        function yPx(val) {
            return padT + plotH - (val - globalMin) / yRange * plotH;
        }

        /* Per-violin geometry */
        var slotW     = plotW / nViolins;
        var halfViolin = slotW * 0.38;  /* max half-width of the KDE shape  */

        var fillColors   = ['rgba(220,50,50,0.45)',  'rgba(50,100,220,0.45)'];
        var strokeColors = ['rgba(180,20,20,0.9)',   'rgba(20,60,180,0.9)'];

        for (var v = 0; v < nViolins; v++) {
            var r       = results[v];
            var centerX = padL + (v + 0.5) * slotW;
            var dX      = r.densityX;
            var dY      = r.densityY;
            var nPts    = dX.length;

            if (nPts === 0) continue;

            /* ---- Violin shape ---------------------------------------- */
            ctx.beginPath();
            /* Right side: low → high */
            ctx.moveTo(centerX + dY[0] * halfViolin, yPx(dX[0]));
            for (var i = 1; i < nPts; i++)
                ctx.lineTo(centerX + dY[i] * halfViolin, yPx(dX[i]));
            /* Left side: high → low (mirrored) */
            for (var i = nPts - 1; i >= 0; i--)
                ctx.lineTo(centerX - dY[i] * halfViolin, yPx(dX[i]));
            ctx.closePath();
            ctx.fillStyle   = fillColors[v % fillColors.length];
            ctx.fill();
            ctx.strokeStyle = strokeColors[v % strokeColors.length];
            ctx.lineWidth   = 1;
            ctx.stroke();

            /* ---- Whisker line + end caps ------------------------------ */
            var capHalf = slotW * 0.07;
            ctx.strokeStyle = strokeColors[v % strokeColors.length];
            ctx.lineWidth   = 1.5;
            ctx.beginPath();
            /* vertical line */
            ctx.moveTo(centerX, yPx(r.whiskerLow));
            ctx.lineTo(centerX, yPx(r.whiskerHigh));
            /* bottom cap */
            ctx.moveTo(centerX - capHalf, yPx(r.whiskerLow));
            ctx.lineTo(centerX + capHalf, yPx(r.whiskerLow));
            /* top cap */
            ctx.moveTo(centerX - capHalf, yPx(r.whiskerHigh));
            ctx.lineTo(centerX + capHalf, yPx(r.whiskerHigh));
            ctx.stroke();

            /* ---- Median dot ------------------------------------------- */
            ctx.beginPath();
            ctx.arc(centerX, yPx(r.median), 4, 0, 2 * Math.PI);
            ctx.fillStyle   = 'white';
            ctx.fill();
            ctx.strokeStyle = strokeColors[v % strokeColors.length];
            ctx.lineWidth   = 1.5;
            ctx.stroke();

            /* ---- X-axis label ----------------------------------------- */
            ctx.fillStyle  = '#333';
            ctx.font       = '11px sans-serif';
            ctx.textAlign  = 'center';
            var parts = labels[v].split('\n');
            parts.push('n=' + r.n.toLocaleString());
            var labelY = h - padB + 14;
            for (var p = 0; p < parts.length; p++) {
                ctx.fillText(parts[p], centerX, labelY + p * 13);
            }
        }

        /* ---- Y axis line --------------------------------------------- */
        ctx.beginPath();
        ctx.moveTo(padL, padT);
        ctx.lineTo(padL, padT + plotH);
        ctx.strokeStyle = '#bbb';
        ctx.lineWidth   = 1;
        ctx.stroke();

        /* ---- Y axis ticks and labels ---------------------------------- */
        var nTicks = 5;
        ctx.fillStyle  = '#555';
        ctx.font       = '10px sans-serif';
        ctx.textAlign  = 'right';
        for (var t = 0; t <= nTicks; t++) {
            var val = globalMin + (t / nTicks) * yRange;
            var py  = yPx(val);
            /* tick mark */
            ctx.beginPath();
            ctx.moveTo(padL - 4, py);
            ctx.lineTo(padL, py);
            ctx.strokeStyle = '#bbb';
            ctx.lineWidth   = 1;
            ctx.stroke();
            /* tick label */
            ctx.fillText(val.toPrecision(3), padL - 6, py + 3);
        }

        /* ---- Y axis label (rotated) ----------------------------------- */
        if (yLabel) {
            ctx.save();
            ctx.translate(13, padT + plotH / 2);
            ctx.rotate(-Math.PI / 2);
            ctx.textAlign  = 'center';
            ctx.fillStyle  = '#555';
            ctx.font       = '11px sans-serif';
            ctx.fillText(yLabel, 0, 0);
            ctx.restore();
        }
    }


    function buildViolinFromMeta(exprVec, metaName, selCells) {
        /* load a binary meta vector, split the exprVector by it and make two violin plots, one meta value vs the other.  */
        var metaInfo = db.findMetaInfo(metaName);
        if (metaInfo.valCounts.length!==2) {
            alert("Config error: meta field in 'violinField', '"+db.conf.violinField+"' does not have two distinct values.");
            return;
        }

        var labelList = [metaInfo.valCounts[0][0], metaInfo.valCounts[1][0]];
        db.loadMetaVec( metaInfo,
                function(metaArr) {
                    var dataList = splitExprByMetaSelected(exprVec, metaArr, selCells);
                    buildViolinFromValues(labelList, dataList);
                },
                null, {}, db.conf.binStrategy);
    }

    //function removeViolinPlot() {
        /* destroy the violin plot */
        //if ("violinChart" in window)
            //window.violinChart.destroy();
        //$('#tpViolinCanvas').remove();
    //}

    function buildViolinPlot() {
        /* create the violin plot at the bottom right, depending on the current selection and the violinField config */
        var exprVec = gLegend.exprVec;
        if (exprVec===undefined)
            return;

        var dataList = [];
        var labelList = [];
        var selCells = renderer.getSelection();

        // filter exprVec by background
        if (background !== null) {
            var ourSelCells = {};
            for (var i = 0; i < selCells.length; i++) {
                ourSelCells[selCells[i]] = true;
            }
            var ourCells = {};
            for (i = 0; i < background.length; i++) {
                ourCells[background[i]] = true;
            }

            var result = [];
            var renamedSelCells = [];
            for (i = 0; i < exprVec.length; i++) {
                if (i in ourSelCells) {
                    renamedSelCells.push(result.length);
                    result.push(exprVec[i]);
                } else if (i in ourCells) {
                    result.push(exprVec[i]);
                }
            }
            exprVec = result;
            selCells = renamedSelCells;
        }
        // if we have a violin meta field to split on, make two violin plots, metavalue vs rest
        // restrict the plot to the selected cells, if any
        if (db.conf.violinField!==undefined) {
            buildViolinFromMeta(exprVec, db.conf.violinField, selCells);
        } else {
            // there is no violin field
            if (selCells.length===0) {
                // no selection, no violinField: default to a single violin plot
                dataList = [exprVec]; // Float32Array passed directly; worker will copy it
                if (background === null) {
                    labelList = ['All cells'];
                } else {
                    labelList = ['Background\ncells'];
                }
                buildViolinFromValues(labelList, dataList);
            } else {
                // cells are selected and no violin field: make two violin plots, selected against other cells
                dataList = splitExpr(exprVec, selCells);
                if (background === null) {
                    labelList = ['Selected', 'Others'];
                } else {
                    labelList = ['Selected', 'Background'];
                }
                if (dataList[1].length===0) {
                    dataList = [dataList[0]];
                    labelList = ['All Selected'];
                }
                buildViolinFromValues(labelList, dataList);
            }
        }
    }

    function selectizeSetValue(elId, name) {
        /* set a gene combobox to a given value. Works for both selectize typeahead
         * and the select2 dropdown used for small gene sets. Does not fire change. */
        if (name===undefined)
            return;
        var el = getById(elId);
        if (el && el.selectize) {
            el.selectize.addOption({id: name, text: name});
            el.selectize.setValue(name, 1); // 1 = do not fire change
        } else if ($("#"+elId+"_chosen").length > 0) {
            // chosen dropdown (used for heatmap gene combos)
            $("#"+elId).val(name).trigger("chosen:updated");
        } else {
            // select2: change.select2 updates the UI without firing user change handlers
            $("#"+elId).val(name).trigger("change.select2");
        }
    }

    function selectizeClear(elId) {
        /* clear a gene combobox. Works for selectize, chosen, and select2. */
        var el = getById(elId);
        if (!el) return;
        if (el.selectize)
            el.selectize.clear();
        else if ($("#"+elId+"_chosen").length > 0)
            $("#"+elId).val("").trigger("chosen:updated");
        else
            $("#"+elId).val(null).trigger("change.select2");
    }

    function colorByNothing() {
        /* color by nothing, rarely needed */
        renderer.setColors([cNullColor]);
        var cellCount = db.conf.sampleCount;
        renderer.setColorArr(new Uint8Array(cellCount));
        gLegend.rows = [];
        gLegend.title = "Nothing selected";
        gLegend.subTitle = "";
        gLegend.rows.push( {
                color:cNullColor, defColor:null, label:"No Value",
                count:cellCount, intKey:0, strKey:null
        } );
        buildLegendBar();
    }

    function buildWatermark(myRend, showWatermark) {
        /* update the watermark behind the image */
        if (myRend===undefined)
            myRend = renderer;

        if (!myRend.isSplit() && !showWatermark) {
            myRend.setWatermark("");
            return;
        }

        let prefix = "";
        if (db.conf.coords.length!==1)
            prefix = myRend.coords.coordInfo.shortLabel+": ";

        let labelStr;
        if (gLegend.type==="expr")
            labelStr = prefix+gLegend.geneSym;
        else
            labelStr = prefix+gLegend.metaInfo.label;

        let waterLabel;
        if (db.isAtacMode())
            waterLabel= labelStr.split("|").length + " peak(s)";
        else
            waterLabel = labelStr;
        myRend.setWatermark(waterLabel);
    }

    function colorByLocus(locusStr, onDone, locusLabel) {
        /* colorByLocus aka colorByGene: color by a gene or peak, load the
         * array into the renderer and call onDone or just redraw peak can be
         * in format: +chr1:1-1000
         * gene can be in format: geneSym or geneSym=geneId
         * */
        if (onDone===undefined || onDone===null)
            onDone = function() { renderer.drawDots(); };

        function gotGeneVec(exprArr, decArr, locusStr, geneDesc, binInfo) {
            /* called when the expression vector has been loaded and binning is done */
            if (decArr===null)
                return;
            if(DEBUG) console.log("Received expression vector, for "+locusStr+", desc: "+geneDesc);
            // update the URL and possibly the gene combo box
            if (locusStr.indexOf("|") > -1) {
                if (locusStr.length < 600)
                    // this is rare, so just completely skip this URL change now
                    changeUrl({"locus":locusStr, "meta":null});
            } else
                changeUrl({"gene":locusStr, "meta":null});

            var colors = makeLegendExpr(locusStr, geneDesc, binInfo, exprArr, decArr);

            renderer.setColorArr(decArr);
            renderer.setColors(colors);

            if (renderer.childPlot && document.getElementById("splitJoinBox").checked) {
                renderer.childPlot.setColors(legendGetColors(gLegend.rows));
                renderer.childPlot.setColorArr(decArr);
                buildWatermark(renderer.childPlot);
            }

            buildWatermark(renderer);
            buildLegendBar();
            renderer.hideFlipbook();
            onDone();

            // update the "recent genes" div
            for (var i = 0; i < gRecentGenes.length; i++) {
                // remove previous gene entry with the same symbol
                var recIntId = gRecentGenes[i][0];
                if (!db.isAtacMode())
                    recIntId = recIntId.split("|")[0]; // only keep geneId for comparisons
                if (recIntId===locusStr || gRecentGenes[i][1]===locusStr) { // match symbol or ID
                    gRecentGenes.splice(i, 1);
                    break;
                }
            }

            // make sure that recent genes table has symbol and Id
            var locusWithSym = locusStr;
            if (db.isAtacMode()) {
                for (let qg of db.conf.quickGenes) {
                    if (qg[0]===locusStr) {
                        geneDesc = qg[1];
                        //selectizeSetValue(geneDesc);
                        let geneId = db.mustFindOneGeneExact(geneDesc);
                        updatePeakListWithGene(geneId);
                        updatePeakListCheckboxes(locusStr);
                    }
                }
                //locusWithSym = shortenRange(locusStr);
            } else {
                if (locusStr.indexOf("+")===-1) {
                    let geneInfo = db.getGeneInfo(locusStr);
                    if ((geneInfo.sym!==geneInfo.geneId))
                        locusWithSym = geneInfo.id+"|"+geneInfo.sym;
                } else { 
                    let geneCount = locusStr.split("+").length;
                    locusWithSym = locusStr+"|Sum of "+geneCount+" genes";
                }
            }

            if (db.isAtacMode()) {
                selectizeSetValue(geneDesc)
            }
            gRecentGenes.unshift([locusWithSym, geneDesc]); // insert at position 0
            gRecentGenes = gRecentGenes.slice(0, 9); // keep only nine last
            buildGeneTable(null, "tpRecentGenes", null, null, gRecentGenes);
            $('#tpRecentGenes .tpGeneBarCell').click( onGeneClick );
            resizeGeneTableDivs("tpRecentGenes");
        }

        // clear the meta combo
        $('#tpMetaCombo').val(0).trigger('chosen:updated');

        if(DEBUG) console.log("Loading gene expression vector for "+locusStr);

        db.loadExprAndDiscretize(locusStr, gotGeneVec, onProgress, db.conf.binStrategy);

    }

    function colorByMultiGenes(geneIds, syms) {
        var locusLabel = syms.join("+");
        colorByLocus(geneIds.join("+"), null, locusLabel)
    }


    function gotCoords(coords, info, clusterInfo, newRadius, rend) {
        /* called when the coordinates have been loaded */
        rend = rend || renderer;
        rend._suppressDraw = false;  // allow drawing now that real coords have arrived
        if (coords.length===0)
            alert("cellBrowser.js/gotCoords: coords.bin seems to be empty");
        var opts = {};
        if (newRadius)
            opts["radius"] = newRadius;

        // label text can be overriden by the user cart
        var labelField = db.conf.labelField;

        if (clusterInfo) {
            var origLabels = [];
            var clusterMids = clusterInfo.labels;
            // old-style files contain just coordinates, no order
            if (clusterMids === undefined) {
                clusterMids = clusterInfo;
            }

            for (var i = 0; i < clusterMids.length; i++) {
                origLabels.push(clusterMids[i][2]);
            }
            rend.origLabels = origLabels;
         }

        if (clusterInfo && clusterInfo.lines) {
            opts["lines"] = clusterInfo.lines;
            opts["lineWidth"] = db.conf.lineWidth;
            opts["lineColor"] = db.conf.lineColor;
            opts["lineAlpha"] = db.conf.lineAlpha;
        }

        rend.setCoords(coords, clusterMids, info, opts);
        buildWatermark(rend);
    }

    function computeAndSetLabels(values, metaInfo, rend) {
        /* recompute the label positions and redraw everything. Updates the dropdown. */
        rend = rend || renderer;
        var labelCoords;

        var coords = rend.coords.orig;
        var names = null;
        if (metaInfo.type !== "float" && metaInfo.type !== "int") {
            var names = metaInfo.ui.shortLabels;
        }

        if(DEBUG) console.time("cluster centers");
        var calc = rend.calcMedian(coords, values, names, metaInfo.origVals);

        labelCoords = [];
        for (var label in calc) {
            var labelInfo = calc[label];
            var midX = selectMedian(labelInfo[0]);
            var midY = selectMedian(labelInfo[1]);
            labelCoords.push([midX, midY, label]);
        }
        if(DEBUG) console.timeEnd("cluster centers");

        rend.setLabelCoords(labelCoords);
        rend.setLabelField(metaInfo.name);

        if (rend === renderer) {
            setLabelDropdown(metaInfo.name);
            updateLabelHighlight(metaInfo.name);
        }
    }

    function setLabelField(labelField, targetRenderer) {
        /* updates the UI: change the field that is used for drawing the labels. 'null' means hide labels. Do not redraw. */
        var rend = targetRenderer || renderer;
        if (labelField===null) {
            rend.setLabelField(null);
            if (!targetRenderer) { setLabelDropdown(null); updateLabelHighlight(null); }
        }
        else {
            var metaInfo = db.findMetaInfo(labelField);
            if (metaInfo.valCounts.length > MAXLABELCOUNT) {
                let valCount = metaInfo.valCounts.length;
                alert("Error: This field contains "+valCount+" different values. "+
                    "The limit is "+MAXLABELCOUNT+". Too many labels overload the screen.");
                rend.setLabelField(null);
                if (!targetRenderer) setLabelDropdown(null);
                return;
            }
            if (metaInfo.arr) // preloaded
                computeAndSetLabels(metaInfo.arr, metaInfo, rend);
            else
                db.loadMetaVec(metaInfo, function(values, mi) {
                    computeAndSetLabels(values, mi, rend);
                    rend.drawDots(); // redraw after async label load completes
                });
        }
    }

   function updateLabelHighlight(fieldName) {
       /* highlight the meta sidebar item for the current label field */
       $('.tpMetaBox').removeClass('tpMetaLabelSelect');
       if (fieldName) {
           var fieldIdx = db.fieldNameToIndex(fieldName);
           if (fieldIdx >= 0) $('#tpMetaBox_'+fieldIdx).addClass('tpMetaLabelSelect');
       }
   }

   function setColorByDropdown(fieldName) {
       /* set the meta 'color by' dropdown to a given value. The value is the meta field name, or its label, or its index */
       var fieldIdx  = db.fieldNameToIndex(fieldName);
       chosenSetValue("tpMetaCombo", "tpMetaVal_"+fieldIdx);
   }

   function setLabelDropdown(fieldName) {
       /* set the meta 'label by' dropdown to a given value. The value is the meta field name, or its short label, or its index 
          The special value null means "No Label" */
       var fieldIdx = "none";
       if (fieldName!==null)
           fieldIdx  = db.fieldNameToIndex(fieldName);
       chosenSetValue("tpLabelCombo", "tpMetaVal_"+fieldIdx);
   }

   function colorByDefaultField(onDone, ignoreUrl) {
       /* get the default color field from the config or the URL and start coloring by it.
        * Call onDone() when done. Returns false if coloring is not possible. */
       let defLabelField = getActiveLabelField();

       setLabelDropdown(defLabelField);

       var colorType = "meta";
       var colorBy = db.getDefaultColorField();

       if (ignoreUrl!==true) {
           // allow to override coloring by URL args
           if (getVar("gene")!==undefined && db.isAtacMode()) {
               // ATAC datasets have no values per gene, only per peak. Do what typing the gene into the
               // search box does: list the peaks around the gene and keep the default coloring
               if (!db.geneToTss)
                   db.indexGenesAtac();
               let geneId = db.mustFindOneGeneExact(getVar("gene"));
               if (geneId!==null && geneId in db.geneToTss)
                   updatePeakListWithGene(geneId);
               changeUrl({"gene":null});
               activateTab("gene");
           }
           else if (getVar("gene")!==undefined) {
               colorType = "gene";
               colorBy = getVar("gene");
               activateTab("gene");
           }
           else if (getVar("meta")!==undefined) {
               colorType = "meta";
               colorBy = getVar("meta");
               activateTab("meta");
           } else if (getVar("locus")!==undefined) {
               colorType = "locus";
               colorBy = getVar("locus");
               activateTab("gene");
               if (getVar("locusGene")!==undefined) {
                   let geneId = getVar("locusGene");
                   updatePeakListWithGene(geneId);
               }
           }
        }

       gLegend = {};
       if (colorType==="meta" && colorBy!==null) {
           colorByMetaField(colorBy, onDone);
           // update the meta field combo box
           var fieldIdx  = db.fieldNameToIndex(colorBy);
           if (fieldIdx===null) {
               alert("Default coloring is configured to be on field "+colorBy+
                    " but cannot find a field with this name, using field 1 instead.");
               fieldIdx = 1;
           }

           setColorByDropdown(colorBy);
           $('#tpMetaBox_'+fieldIdx).addClass('tpMetaSelect');
       }
       else {
           if (colorType==="locus") {
               colorByLocus(colorBy, onDone);
               peakListSetStatus(colorBy);
           } else {
               // must be gene then
               var geneId = db.mustFindOneGeneExact(colorBy);
               colorByLocus(geneId, onDone);
           }
        }
       return true;
   }

   function makeFullLabel(db) {
       /* return full name of current dataset, including parent names */
       var nameParts = [];
       var parents = db.conf.parents;
       if (parents)
           for (var i=0; i < parents.length; i++)
               if (parents[i][0]!="") // "" is the root dataset = no need to add
                   nameParts.push( parents[i][1] );

       nameParts.push( db.conf.shortLabel );
       var datasetLabel = nameParts.join(" - ");
       return datasetLabel;
   }

   function gotSpatial(img) {
       /* called when the spatial image has been loaded */
       renderer.setBackground(img);
       if (renderer.readyToDraw()) {
        renderer.drawDots();
       } else if(DEBUG) {
        console.log("got spatial, but cannot draw yet");
       }
   }

   function plotTrace(cellId) {
       /* plot a trace of a cell */
       let lineEl = document.createElement('line'); 
       //<line x1="0" y1="80" x2="100" y2="20" stroke="black" />
       lineEl.setAttribute("x1", 5);
       lineEl.setAttribute("y1", 5);
       lineEl.setAttribute("x2", 10);
       lineEl.setAttribute("y2", 5);
       lineEl.setAttribute("stroke", "black");
       lineEl.setAttribute("stroke-width", "2");

       let svgEl = getById("tpTraceSvg");
       svgEl.textContent = "";      // remove all children
       svgEl.appendChild(lineEl);

       let trace = db.traces[cellId];

       if (trace===undefined) {
           svgEl.innerHTML = '<text x="50" y="30" class="heavy">No trace available. Most likely removed due to quality filters.</text>';
           return;
       }

       let traceWidth = parseInt(getById("tpTraceSvg").getAttribute("width"));
       let traceHeight = 100.0;

       let traceMin = 999999;
       let traceMax = -99999;
       if(DEBUG) console.log(trace);

       // TODO: inverting the trace is that the right thing here?
       var newTrace = [];
       for (let i=0; i < trace.length; i++) {
           newTrace.push(-trace[i]);
       }
       trace = newTrace;

       for (let i=0; i < trace.length; i++) {
           let val = trace[i];
           traceMin = Math.min(traceMin, val);
           traceMax = Math.max(traceMax, val);
       }
       if(DEBUG) console.log("Min", traceMin, "Max", traceMax);

       let dataSpan = (traceMax-traceMin);
       let scaleFact = traceHeight / (dataSpan);
       let stepX = traceWidth / trace.length ; // number of pixels per point
       if(DEBUG) console.log("dataSpan", dataSpan, "scaleFact", scaleFact, "stepX", stepX);

       let pixYs = [];
       for (let i=0; i < trace.length; i++) {
           let val = trace[i];
           let pixY = (val-traceMin)*scaleFact;
           pixYs.push(pixY);
           if(DEBUG) console.log(val, pixY);
       }

       let htmls = [];
       for (let i=0; i < trace.length-1; i++) { 
           let x1 = Math.round(i*stepX);
           let x2 = Math.round((i+1)*stepX);
           let y1 = Math.round(pixYs[i]);
           let y2 = Math.round(pixYs[i+1]);
           htmls.push("<line x1='"+x1+"' x2='"+x2+"' y1='"+y1+"' y2='"+y2+"' stroke='black' stroke-width='2'/>");
        }

       svgEl.innerHTML = htmls.join("");
   }

   function buildTraceWindow() {
       /* called when the traces have been loaded */
       renderer.setSize(renderer.getWidth(), renderer.height-traceHeight, true);
       let divEl = document.createElement('div'); 
       divEl.style.position = "absolute";
       divEl.style.left = metaBarWidth+"px";

       var canvLeft = metaBarWidth+metaBarMargin;
       var traceWidth = window.innerWidth - canvLeft - legendBarWidth;
       divEl.style.width = traceWidth+"px";
       divEl.style.height = traceHeight+"px";
       divEl.style.left = metaBarWidth+"px";
       divEl.style.top = (menuBarHeight+toolBarHeight+renderer.height)+"px";
       divEl.id = "tpTraceBar";
       document.body.appendChild(divEl);
       divEl.innerHTML = "<div id='tpTraceTitle'>Calcium Trace</div>"+
           '<svg id="tpTraceSvg" width="'+traceWidth+'" height="'+traceHeight+'" xmlns="http://www.w3.org/2000/svg">';

       let cellId = getVar("cell");
       if (cellId)
           plotTrace(cellId);
   }

   function gotTraces(traces) {
       /* called when the traces have been loaded */
       buildTraceWindow();
   }

   function loadAndRenderData() {
    /* init the basic UI parts, the main renderer in the center, start loading and draw data when ready
     */
       var forcePalName = getVar("pal", null);

       var loadsDone = 0;

       var selList = null; // search expression to select, in format accepted by findCellsMatchingQueryList()

       function doneOnePart() {
       /* make sure renderer only draws when both coords and other data have loaded */
           loadsDone +=1;
           if (loadsDone===2) {
               buildLegendBar();

               // the label field comes from the URL (label=) or from the dataset's labelField
               let startLabelField = getActiveLabelField();
               if (startLabelField && db.findMetaInfo(startLabelField))
                   setLabelField(startLabelField);

               if (forcePalName!==null) {
                   legendChangePaletteAndRebuild(forcePalName);
               }
               else
                   renderer.setColors(legendGetColors(gLegend.rows));


               renderer.setTitle("Dataset: "+makeFullLabel(db));
               updateCellCount();

               if (selList)
                   findCellsMatchingQueryList(selList, function (cellIds) {
                        renderer.selectSet(cellIds);
                        renderer.drawDots();
                   });
               else
                   renderer.drawDots();

               // this requires coordinates to be loaded
               if (getVar("cell")!==undefined) {
                   selectCellsById([getVar("cell")], false, null)
               }

               //if (db.conf.multiModal && db.conf.multiModal.splitPrefix)
                   //renderer.split();
               if (db.conf.split) {
                   let splitOpts = db.conf.split;
                   //configureRenderer(splitOpts[0]);
                   //renderer.drawDots();
                   //buildWatermark();
                   //buildWatermark();
                   activateSplit();
                   renderer.childPlot._suppressDraw = true; // suppress until UMAP coords arrive
                   renderer.childPlot.clear();
                   configureRenderer(splitOpts, renderer.childPlot);
                   $("#splitJoinDiv").show();
                   $("#splitJoinBox").prop("checked", true);
                   //buildWatermark();
                   //renderer.drawDots();
                   changeUrl({"layout":null, "meta":null, "gene":null});
                   renderer.drawDots();
               } else if (getVar("split") === "1") {
                   activateSplit();
                   renderer.drawDots();
               } else {
                    $("#splitJoinDiv").hide();
               }
               cbTiming("render");
           }
       }

       function guessRadiusAlpha(dotCount) {
           /* return reasonable radius and alpha values for a number of dots */
           if (dotCount<3000)
               return [4, 0.7];
           if (dotCount<6000)
               return [4, 0.6];
           if (dotCount<10000)
               return [3, 0.5];
           if (dotCount<35000)
               return [2, 0.3];
           if (dotCount<90000)
               return [1, 0.5];
           // everything else
           return [0, 0.3];
       }

       function makeRendConf(dbConf, dotCount) {
           /* return the 'args' object for the renderer, based on dbConf and count of dots */
           var rendConf = {};

           var radius = dbConf.radius;
           var alpha = dbConf.alpha;

           if (radius===undefined || alpha===undefined) {
               var radiusAlpha = guessRadiusAlpha(dotCount);

               if (radius===undefined)
                   radius = radiusAlpha[0];
               if (alpha===undefined)
                   alpha = radiusAlpha[1];
            }

           rendConf["radius"] = radius;
           rendConf["alpha"] = alpha;

           rendConf["mode"] = "move"; // default mode, one of "move", "select" or "zoom"

           return rendConf;
        }

       var coordIdx = parseInt(getVar("layout", "0"))

       function gotFirstCoords(coords, info, clusterMids) {
           /* XX very ugly way to implement promises. Need to rewrite with promise() one day . */
           cbTiming("coords");
           gotCoords(coords, info, clusterMids);
           chosenSetValue("tpLayoutCombo", coordIdx);
           doneOnePart();
       }

       var rendConf = makeRendConf(db.conf, db.conf.sampleCount);
       renderer.initPlot(rendConf);
       renderer.clear(); // remove stale image from previous dataset while new one loads

       renderer.labelsHiddenByLayout = !layoutShowsLabels(coordIdx);
       // no labels unless the URL (label=) or the dataset's labelField sets a field, see getActiveLabelField()
       let urlLabelField = getActiveLabelField();
       if (urlLabelField===null || !db.findMetaInfo(urlLabelField)) {
           renderer.setLabelField(null);
        }

       buildLeftSidebar();
       // the menu bar is built once per page; show its DE item per dataset
       $('#tpDeMenu').parent().toggle(deAvailable());
       buildToolBar(db.conf.coords, db.conf, metaBarWidth+metaBarMargin, menuBarHeight);
       buildSelectActions();

       db.loadCoords(coordIdx, gotFirstCoords, gotSpatial, onProgress);

       // Prefetch split coords in parallel so the child panel appears without lag
       if (db.conf.split && db.conf.split.coords) {
           let splitCoordIdx = db.findCoordIdx(db.conf.split.coords);
           if (splitCoordIdx !== undefined && splitCoordIdx !== coordIdx)
               db.loadCoords(splitCoordIdx, function(){}, function(){}, null);
       }

       if ("traces" in db.conf.fileVersions)
           db.loadTraces(gotTraces);

       // -- this should probably go into a new function handleVars() or something like that ---
       if (getVar("select")!==undefined) {
           selList = JSURL.parse(getVar("select"));
       }

       // -- end of handleVars()?

       if (db.conf.atacSearch) {
           // peak loading needs the gene -> peak assignment, as otherwise can't show any peaks on the left
           // so defer the coloring until all the peaks are loaded
           let onLocsDone = function() { colorByDefaultField(doneOnePart); };
           db.loadGeneLocs(db.conf.atacSearch, db.conf.fileVersions.geneLocs, onLocsDone);
       } else {
           // in gene mode, we can start coloring right away
           if (db.conf.display==="heatmap")
               switchToHeat();
           else
               colorByDefaultField(doneOnePart);
       }

       // pre-load the dataset description file, as the users will often go directly to the info dialog
       // and the following pre-loads risk blocking this load.
       var jsonUrl = cbUtil.dataUrl([db.conf.name, "desc.json"]) +"?"+db.conf.md5;
       fetch(jsonUrl);

       if (db.conf.sampleCount < 50000) {
           if (db.conf.quickGenes && db.conf.display !== "heatmap")
               db.preloadGenes(db.conf.quickGenes, function() {
                   updateGeneTableColors(null);
                   if (getVar("heat")==="1")
                       onHeatClick();
                }, onProgressConsole, db.conf.binStrategy);
           db.preloadAllMeta();
        }
    }

    function onTransClick(ev) {
    /* user has clicked transparency menu entry */
        var transText = ev.target.innerText;
        var transStr = transText.slice(0, -1); // remove last char
        var transFloat = 1.0 - (parseFloat(transStr)/100.0);
        transparency = transFloat;
        plotDots();
        $("#tpTransMenu").children().removeClass("active");
        $("#tpTrans"+transStr).addClass("active");
        renderer.render(stage);
    }

    function legendSort(sortBy) {
        /* sort the legend by "name" or "count" or "orderKey"*/
        var rows = gLegend.rows;

        if (sortBy==="name") {
            // index 2 is the label
            rows.sort(function(a, b) { return naturalSort(a.label, b.label); });
        } else if (sortBy==="count" || sortBy==="freq") {
            // sort this list by count = index 3
            rows.sort(function(a, b) { return b.count - a.count; }); // reverse-sort by count
        } else {
            rows.sort(function(a, b) { return a.orderKey - b.orderKey; }); // sort by order key
        }
        buildLegendBar();
    }

    //function filterCoordsAndUpdate(cellIds, mode) {
    /* hide/show currently selected cell IDs or "show all". Rebuild the legend and the coloring. */
        //if (mode=="hide")
            //shownCoords = removeCellIds(shownCoords, cellIds);
        //else if (mode=="showOnly")
            //shownCoords = showOnlyCellIds(shownCoords, cellIds);
        //else
            //shownCoords = allCoords.slice();

        //pixelCoords = scaleData(shownCoords);

        //makeLegendObject();
        //buildLegendBar();
        //gSelCellIds = {};
        //plotDots();
        //renderer.render(stage);
        //menuBarShow("#tpShowAllButton");
    //}

    /* function onHideSelectedClick(ev) {
     user clicked the hide selected button
        filterCoordsAndUpdate(gSelCellIds, "hide");
        menuBarHide("#tpFilterButton");
        menuBarHide("#tpOnlySelectedButton");
        menuBarShow("#tpShowAllButton");
        ev.preventDefault();
    }


    function onShowOnlySelectedClick(ev) {
     // user clicked the only selected button
        filterCoordsAndUpdate(gSelCellIds, "showOnly");
        menuBarHide("#tpFilterButton");
        menuBarHide("#tpOnlySelectedButton");
        menuBarShow("#tpShowAllButton");
        ev.preventDefault();
    }

    function onShowAllClick(ev) {
    // user clicked the show all menu entry
        //gSelCellIds = {};
        filterCoordsAndUpdate(gSelCellIds, "showAll");
        shownCoords = allCoords.slice(); // complete copy of list, fastest in Blink
        pixelCoords = scaleData(shownCoords);
        makeLegendObject();
        buildLegendBar();
        gClasses = assignCellClasses();
        plotDots();
        menuBarHide("#tpFilterButton");
        menuBarHide("#tpOnlySelectedButton");
        menuBarHide("#tpShowAllButton");
        gLegend.lastClicked = null;
        renderer.render(stage);
    } */

    function onHideShowLabelsClick(ev) {
    /* user clicked the hide labels / show labels menu entry */
        if ($("#tpHideMenuEntry").text()===SHOWLABELSNAME) {
            renderer.setShowLabels(true);
            $("#tpHideMenuEntry").text(HIDELABELSNAME);
        }
        else {
            renderer.setShowLabels(false);
            $("#tpHideMenuEntry").text(SHOWLABELSNAME);
        }

        renderer.drawDots();
    }

    function onToggleDarkModeClick(ev) {
    /* user clicked the Toggle Dark Mode menu entry */
        if (lightMode === 1) {
            lightMode = 2;
            $("#tpDarkMenuEntry").text("Enable Light Mode");
        }
        else {
            lightMode = 1;
            $("#tpDarkMenuEntry").text("Enable Dark Mode");
        }

        // Adjust colors of all elements
        renderer.setLightMode(lightMode);
        updateLightModeHTML(lightMode);
    }

    function updateLightModeHTML(lightMode) {
        // Update ext CSS files
        // const extCssIdNames = [
        //     "jquery-ui-1.12.1",
        //     "spectrum-1.8.0",
        //     "jquery.contextMenu",
        //     "bootstrap.min",
        //     "introjs.2.4.0.min",
        //     "bootstrap-dropmenu.min",
        //     "chosen.1.8.2.min",
        //     "selectize.bootstrap3",
        //     "theme.bootstrap_3"
        // ];
        
        // for(let cssId of extCssIdNames) {
        //     const newTheme = lightMode === 1 ? "light" : "dark";
        //     const cssFName = `ext/${cssId}.${newTheme}.css`;
        //     let el = document.getElementById(cssId);
        //     if (el) {
        //         el.href = cssFName;
        //     } else {
        //         console.warn(`Missing CSS element ${cssId}`);
        //     }
        // }

        // // Update css/cellBrowser.css
        // let cellBrowserCSS = document.getElementById('cellBrowser');
        // if(cellBrowserCSS) {
        //     if(lightMode === 1) {
        //         cellBrowserCSS.href = "css/cellBrowser.light.css"
        //     } else {
        //         cellBrowserCSS.href = "css/cellBrowser.dark.css"
        //     }
        // } else {
        //     console.warn(`Missing CSS element cellBrowser`);
        // }

        let darkModeCSS = document.getElementById('darkMode');

        // If the dark mode sheet doesn't exist
        if(lightMode === 1) {
            if(darkModeCSS) {
                darkModeCSS.disabled = true;
            }
        } else {
            if(darkModeCSS) {
                darkModeCSS.disabled = false;
            } else {
                // Add the dark mode stylesheet
                // TODO: Add this to cellbrowser.py
                let darkStyle = document.createElement('link');
                darkStyle.id = 'darkMode';
                darkStyle.rel = 'stylesheet';
                darkStyle.href = 'css/darkMode.css';
                document.head.appendChild(darkStyle);
            }
        }

        if(lightMode === 1) {
            $('#tpTooltip').css('background-color', 'rgba(255, 255, 255, 0.85)');
            $('#tpTooltip').css('border-color', 'black');
        } else {
            $('#tpTooltip').css('background-color', 'rgba(0, 0, 0, 0.85)');
            $('#tpTooltip').css('border-color', 'white');
        }
    }

    function onSizeClick(ev) {
    /* user clicked circle size menu entry */
        var sizeText = ev.target.innerText;
        var sizeStr = sizeText.slice(0, 1); // keep only first char
        circleSize = parseInt(sizeStr);
        $("#tpSizeMenu").children().removeClass("active");
        $("#tpSize"+circleSize).addClass("active");
        plotDots();
        renderer.render(stage);
    }

    function onZoom100Click(ev) {
    /* in addition to zooming (done by maxPlot already), reset the URL */
        changeUrl({'zoom':null});
        renderer.zoom100();
        renderer.drawDots();
        $("#tpZoom100Button").blur(); // remove focus
        ev.preventDefault();
        return false;
    }

    function activateMode(modeName) {
        renderer.activateMode(modeName);
    }

    function onZoomOutClick(ev) {
        var zoomRange = renderer.zoomBy(0.8);
        pushZoomState(zoomRange);
        renderer.drawDots();
        ev.preventDefault();
    }

    function onZoomInClick(ev) {
        var zoomRange = renderer.zoomBy(1.2);
        pushZoomState(zoomRange);
        renderer.drawDots();
        ev.preventDefault();
    }

    function onWindowResize(ev) {
        /* called when window is resized by user */
        if (ev.target.id==="tpHeat") // hack: do not do anything if jquery resizable() started this.
            return;
        resizeDivs();
    }

    function onColorPaletteClick(ev) {
        /* called when users clicks a color palette */
        var palName = ev.target.getAttribute("data-palette");
        if (palName==="default")
            legendSetColors(gLegend, null) // reset the colors
        legendChangePaletteAndRebuild(palName);
        renderer.drawDots();
    }

    function buildEmptyLegendBar(fromLeft, fromTop) {
        // create an empty right side legend bar
        var htmls = [];
        htmls.push("<div id='tpLegendBar' style='position:absolute;top:"+fromTop+"px;left:"+fromLeft+"px; width:"+legendBarWidth+"px'>");
        htmls.push("<div class='tpSidebarHeader'><div style='float:left'>Legend</div>");

        //htmls.push("<div id='tpToolbarButtons' style='padding-bottom: 2px'>");
        htmls.push("<div style='float:right' class='btn-group btn-group-xs'>");
            htmls.push("<button type='button' class='btn btn-default dropdown-toggle' data-toggle='dropdown' aria-haspopup='true' aria-expanded='false' id='tpChangeColorScheme'>Colors&nbsp;<span class='caret'> </span></button>");
            htmls.push('<ul class="dropdown-menu pull-right">');
            htmls.push('<li><a class="tpColorLink" data-palette="default" href="#">Reset to Default</a></li>');
            htmls.push('<li><a class="tpColorLink" data-palette="rainbow" href="#">Qualitative: Rainbow</a></li>');
            htmls.push('<li><a class="tpColorLink" data-palette="tatarize" href="#">Qualitative: Tatarize</a></li>');
            htmls.push('<li><a class="tpColorLink" data-palette="iwanthue" href="#">Qualitative: Iwanthue</a></li>');
            htmls.push('<li><a class="tpColorLink" data-palette="tol-dv" href="#">Semi-Qualitative: Paul Tol&#39;s</a></li>');
            //htmls.push('<li><a class="tpColorLink" data-palette="cb-Paired" href="#">Qualitative: paired</a></li>');
            //htmls.push('<li><a class="tpColorLink" data-palette="cb-Set3" href="#">Qualitative: pastel</a></li>');
            htmls.push('<li><a class="tpColorLink" data-palette="blues" href="#">Gradient: shades of blue</a></li>');
            htmls.push('<li><a class="tpColorLink" data-palette="reds" href="#">Gradient: shades of red</a></li>');
            htmls.push('<li><a class="tpColorLink" data-palette="tol-sq-blue" href="#">Gradient: beige to red</a></li>');
            htmls.push('<li><a class="tpColorLink" data-palette="tol-rainbow" href="#">Gradient: dark rainbow</a></li>');
            htmls.push('<li><a class="tpColorLink" data-palette="blueWhiteRed" href="#">Gradient: blue to white to red</a></li>');
            htmls.push('<li><a class="tpColorLink" data-palette="viridis" href="#">Gradient: Viridis</a></li>');
            htmls.push('<li><a class="tpColorLink" data-palette="magma" href="#">Gradient: Magma</a></li>');
            htmls.push('<li><a class="tpColorLink" data-palette="inferno" href="#">Gradient: Inferno</a></li>');
            htmls.push('<li><a class="tpColorLink" data-palette="plasma" href="#">Gradient: Plasma</a></li>');
            htmls.push('<li><a class="tpColorLink" data-palette="blue" href="#">Single color: Blue</a></li>');
            htmls.push('</ul>');
        htmls.push("</div>"); // btn-group
        //htmls.push("</div>"); // tpToolbarButtons

        htmls.push("</div>"); // tpSidebarHeader

        //htmls.push("<div id='tpLegendTitleBox' style='position:relative; width:100%; height:1.5em'>");
        htmls.push("<div id='tpLegendContent'>");
        htmls.push("</div>"); // content
        htmls.push("</div>"); // bar
        $(document.body).append(htmls.join(""));

        $(".tpColorLink").click( onColorPaletteClick );
    }

    function getTextWidth(text, font) {
        // re-use canvas object for better performance
        // http://stackoverflow.com/questions/118241/calculate-text-width-with-javascript
        var canvas = getTextWidth.canvas || (getTextWidth.canvas = document.createElement("canvas"));
        var context = canvas.getContext("2d");
        context.font = font;
        var metrics = context.measureText(text);
        return metrics.width;
    }

    function populateTable(table, rows, cells, content) {
    /* build table from DOM objects */
        var is_func = (typeof content === 'function');
        if (!table) table = document.createElement('table');
        for (var i = 0; i < rows; i++) {
            var row = document.createElement('tr');
            for (var j = 0; j < cells; j++) {
                row.appendChild(document.createElement('td'));
                var text = !is_func ? (content + '') : content(table, i, j);
                row.cells[j].appendChild(document.createTextNode(text));
            }
            table.appendChild(row);
        }
        return table;
    }

    function legendGetColors(rows) {
    /* go over the legend lines: create an array of colors in the order of their meta value indexes.
     * (the values in the legend may be sorted not in the order of their internal indices) */
        if (rows===undefined)
            return [];

        var colArr = [];
        for (var i = 0; i < rows.length; i++) {
            var row = rows[i];
            var col = row.color;
            if (col===null)
                col = row.defColor; // only use default color if nothing else set

            var idx = row.intKey;
            colArr[idx] = col; // 0 = color
        }

        return colArr;
    }

    function legendUpdateLabels(fieldName) {
        /* re-copy the labels into the legend rows */
        // rows have attributes like these: defColor, currColor, label, count, valueIndex, uniqueKey
        var shortLabels = db.findMetaInfo(fieldName).ui.shortLabels;
        var rows = gLegend.rows;
        for (var i = 0; i < rows.length; i++) {
            var row = rows[i];
            var valIdx = row.intKey;
            var shortLabel = shortLabels[valIdx];
            row.label = shortLabel;
        }
    }

    function legendLabelGetIntKey(legend, findLabel) {
         /* given a label, find the index in the legend */
        let rows = legend.rows;
        for (let i = 0; i < rows.length; i++) {
            let row = rows[i];
            if (row.label === findLabel)
                return row.intKey;
        }
        return null;
     }

    function legendRemoveManualColors(gLegend) {
        /* remove all manually defined colors from the legend */
        // reset the legend object
        legendSetColors(gLegend, null, "color");

        // reset the URL and local storage settings
        var rows = gLegend.rows;
        var urlChanges = {};
        for (var i = 0; i < rows.length; i++) {
            var row = rows[i];
            var urlVar = COL_PREFIX+row.strKey;
            localStorage.removeItem(urlVar);
            urlChanges[urlVar] = null;

        }
        changeUrl(urlChanges);
    }


    function legendChangePaletteAndRebuild(palName, resetManual) {
        /* change the legend color palette and put it into the URL */
        var success = legendSetPalette(gLegend, palName);
        if (success) {
            if (palName==="default") {
                legendRemoveManualColors(gLegend);
                changeUrl({"pal":null});
            }
            else
                changeUrl({"pal":palName});
            buildLegendBar();
            var colors = legendGetColors(gLegend.rows);
            renderer.setColors(colors);
        }
    }

    function legendSetColors(legend, colors, keyName) {
        /* set the colors for all legend rows, keyName can be "color" or "defColor", depending on
         * whether the current row color or the row default color should be changed.
         * colors can also be null to reset all values to null. */
        if (!keyName)
            keyName = "color";
        var rows = legend.rows;
        var palIdx = 0;
        for (let i = 0; i < rows.length; i++) {
            var colorVal = null;
            var legendRow = rows[i];
            // special bins (noExpr=0, nan) always get the null color regardless of position
            if ((legendRow.strKey === "noExpr" && legend.type=="expr") ||
                (likeEmptyString(legendRow.label) && legend.type=="meta")) {
                colorVal = cNullColor;
            } else if (legendRow.strKey === "nan" && legend.type=="expr") {
                colorVal = cNullColor;
            } else if (colors) {
                colorVal = colors[palIdx];
                palIdx++;
            }

            legendRow[keyName] = colorVal;
        }
    }

    function legendSetPalette(legend, origPalName) {
    /* update the defColor [1] attribute of all legend rows. pal is an array of hex colors.
     * Will use the predefined colors that are
     * in the legend.metaInfo.colors configuration, if present.
     * */
        var palName = origPalName;
        if (origPalName==="default") {
            if (legend.rowType==="category")
                palName = datasetQualPalette;
            else
                palName = datasetGradPalette;
        }

        var rows = legend.rows;

        // the number of colors needed is not the number of legend rows, because some values
        // do not get a color from the palette, e.g. "Unknown" and "0" rows
        //var n = rows.length;
        var n = rows.length;
        for (var row of rows) {
            if (row.strKey === "noExpr" || row.strKey === "nan")
                n--;
        }

        var pal = null;
        var usePredefined = false;

        // if this is a field for which colors were defined manually during the cbBuild, use them
        if (legend.metaInfo!==undefined && legend.metaInfo.colors!==undefined && origPalName==="default") {
            // the order of the color values in the metaInfo object is the same as the order of the order of the values in the
            // JSON file. But the legend has been sorted now, so we cannot just copy over the array as it is
            pal = makeColorPalette(palName, rows.length);
            var rows = legend.rows;
            var predefColors = legend.metaInfo.colors;
            for (var i=0; i < rows.length; i++) {
                var origIndex = rows[i].intKey;
                var col = predefColors[origIndex];
                if (col !== null)
                    pal[i] = col;
            }
            usePredefined = true;
        } else
            pal = makeColorPalette(palName, n);

        if (pal===null) {
            alert("Sorry, palette '"+palName+"' does not have "+rows.length+" different colors");
            return false;
        }

        legendSetColors(legend, pal, "defColor");
        legend.palName = palName;

        // update the dropdown menu
        $('.tpColorLink').parent().removeClass("active");
        // force the menu to the "defaults" entry if we're using predefined colors
        if (usePredefined)
            palName = "default";
        $('.tpColorLink[data-palette="'+palName+'"]').parent().addClass("active");
        return true;
    }

     function labelForBinMinMax(binMin, binMax, isAllInt) {
        /* given the min/max of a numeric value bin, return a good legend for it */
        // pretty print the numbers
        var minDig = 2;
        //if (binMin % 1 === 0) // % 1 = fractional part
            //minDig = 0

        var maxDig = 2;
        //if (binMin % 1 === 0)
         //   maxDig = 0


        if (isAllInt) {
            minDig = 0;
            maxDig = 0
        }

        var longLabel = null;
        var legLabel = "";
        if (binMax===0 && binMax===0)
            legLabel = "0";
        else if (binMin==="Unknown")
            legLabel = "Unknown";
        else if (binMin==="NaN")
            legLabel = "NaN";
        else if (binMin!==binMax) {
            longLabel = binMin+' &ndash;'+binMax;

            if (Math.abs(binMin) > 1000000)
                binMin = binMin.toPrecision(4);
            if (Math.abs(binMax) > 1000000)
                binMax = binMax.toPrecision(4);
            if (typeof(binMin)=== 'number')
                binMin = binMin.toFixed(minDig);
            if (typeof(binMax)=== 'number')
                binMax = binMax.toFixed(minDig);

            legLabel = binMin+' &ndash; '+binMax;
        }
        else
            legLabel = binMin.toFixed(minDig);

        if (longLabel===null)
           longLabel = legLabel;
        return {"shortLabel":legLabel, "longLabel":longLabel};
    }

    function makeLegendRowsNumeric(binInfo) {
        /* return an array of legend lines given bin info from gene expression or a numeric meta field  */
        var legendRows = [];

        // figure out if all our ranges are integers
        var isAllInt = true;
        for (var binIdx = 0; binIdx < binInfo.length; binIdx++) {
            let oneBin = binInfo[binIdx];
            var binMin = oneBin[0];
            var binMax = oneBin[1];

            var restMin = binMin - Math.trunc(binMin);
            var restMax = binMax - Math.trunc(binMax);
            if (restMin!==0 || restMax!==0)
                isAllInt = false;
        }

        var colIdx = 0;
        for (var binIdx = 0; binIdx < binInfo.length; binIdx++) {
            let oneBin = binInfo[binIdx];

            var binMin = oneBin[0];
            var binMax = oneBin[1];
            var count  = oneBin[2];

            var legendId = binIdx;

            var labelInfo = labelForBinMinMax(binMin, binMax, isAllInt);
            var legLabel = labelInfo.shortLabel;

            var uniqueKey = legLabel;

            // override any color with the color specified in the current URL
            var savKey = COL_PREFIX+legLabel;
            var legColor = getVar(savKey, null);

            if (binMin===0 && binMax===0) {
                uniqueKey = "noExpr";
                //legColor = cNullColor;
            }
            else if (binMin==="Unknown" && binMax==="Unknown" || (binMin===-12345 && binMax==-12345)) {
                uniqueKey = "nan";
                //legColor = cNullColor;
            }
            else
                colIdx++;

            legendRows.push( {
                "color": legColor,
                "defColor":null,
                "label":legLabel,
                "longLabel":labelInfo.longLabel,
                "count":count,
                "intKey":binIdx,
                "strKey":uniqueKey
            });
        }
        return legendRows;
    }

    function prettifyPeaks(pipePeaks) {
        /* transform chrom|start|end+chrom2|start2|end2 to chrom:start-end<spc>chrom2:start2-end2 */
        var outParts = [];
        var peaks = pipePeaks.split("+");
        for (var pipePeak of peaks) {
            var p = pipePeak.split("|");
            var s = p[0]+":"+p[1]+"-"+p[2];
            outParts.push(s);
        }
        return outParts.join(" ");
    }

    function makeLegendExpr(geneSym, mouseOver, binInfo, exprVec, decExprVec) {
        /* build gLegend object for coloring by expression
         * return the colors as an array of hex codes */

        activateTooltip("#tpGeneSym");

        var legendRows = makeLegendRowsNumeric(binInfo);

        gLegend = {};
        gLegend.type = "expr";
        gLegend.rows = legendRows;
        var subTitle = null;
        if (db.isAtacMode()) {
            let peakCount = geneSym.split("+").length;
            subTitle = prettifyPeaks(geneSym);
            if (peakCount===1) {
                gLegend.title = "One "+gFeatDesc;
            }
            else {
                gLegend.title = ("Sum of "+geneSym.split("+").length) + " "+gFeatDesc+"s";
            }
        }
        else {
            //  make a best effort to find the gene sym and gene ID
            if (geneSym.indexOf("+")===-1) {
                var geneInfo = db.getGeneInfo(geneSym);
                geneSym = geneInfo.sym;
                subTitle = geneInfo.id;
            } else {
                subTitle = "Sum of "+geneSym.split("+").length+" genes";
            }
            gLegend.title = getGeneLabel()+": "+geneSym;
            if (subTitle==geneSym)
                subTitle=null;
        }

        gLegend.titleHover = mouseOver;
        gLegend.geneSym = geneSym;
        gLegend.subTitle = subTitle;
        gLegend.rowType = "range";
        gLegend.exprVec = exprVec; // raw expression values, e.g. floats
        gLegend.decExprVec = decExprVec; // expression values as deciles, array of bytes
        gLegend.selectionDirection = "all";
        var oldPal = getVar("pal", "default")
        legendSetPalette(gLegend, oldPal);

        var colors = legendGetColors(legendRows);
        return colors;
    }

    function alphaNumSearch(genes, saneSym) {
        /* use alpha-num-only search in gene list for saneSym */
        for (var i=0; i<genes.length; i++) {
            var geneSym = genes[i][0];
            if (saneSym===onlyAlphaNum(geneSym))
                return geneSym;
        }
        return null;
    }

    function phoneHome() {
      /* add empty javascript to document so we can count usage at UCSC for grant reports */
      /* -> does this pose a data protection issue? Need to document. Does it require opt-in ? */
      var s = document.createElement( 'script' );
      s.setAttribute( 'src', "https://cells.ucsc.edu/js/cbTrackUsage.js" );
      s.async = true;
      document.body.appendChild( s );
    }

    function onGeneClick (event) {
    /* user clicked on a gene in the gene table */
        var locusId = event.target.getAttribute("data-geneId"); // the geneId of the gene
        var locusLabel = event.target.textContent;
        $('.tpMetaBox').removeClass('tpMetaSelect');
        $('.tpGeneBarCell').removeClass("tpGeneBarCellSelected");
        // XX TODO: How find all the elements with this ID?
        var saneId = onlyAlphaNum(locusId)
        $('#tpGeneBarCell_'+saneId).addClass("tpGeneBarCellSelected");
        $(event.target).addClass("tpGeneBarCellSelected");

        if (db.heatmap)
            db.heatmap.highlightRow(locusLabel);
        else
            colorByLocus(locusId, null, locusLabel);
        event.stopPropagation();
    }

    function showDialogBox(htmlLines, title, options) {
        /* show a dialog box with html in it */
        $('#tpDialog').remove();

        if (options===undefined)
            options = {};

        var addStr = "";
        if (options.width!==undefined)
            addStr = "max-width:"+options.width+"px;";
        var maxHeight = $(window).height()-200;
        // unshift = insert at pos 0
        htmlLines.unshift("<div style='display:none;"+addStr+"' id='tpDialog' title='"+title+"'>");
        htmlLines.push("</div>");
        $(document.body).append(htmlLines.join(""));

        // options.noClose: no X in the title bar, and Escape or a click outside do not close it
        var noClose = (options.noClose===true);
        var dialogOpts = {modal:true, closeOnEscape:!noClose};
        if (options.width!==undefined)
            dialogOpts["width"] = options.width;
        if (options.height!==undefined)
            dialogOpts["height"] = options.height;
        //dialogOpts["maxHeight"] = maxHeight;
        if (options.buttons!==undefined)
            dialogOpts["buttons"] =  options.buttons;
        else
            dialogOpts["buttons"] =  [];

        if (options.showClose!==undefined)
            dialogOpts["buttons"].unshift({ text:"Cancel", click:function() { $( this ).dialog( "close" ); }});
        if (options.showOk!==undefined)
            dialogOpts["buttons"].push({ text: "OK", click:function() { $( this ).dialog( "close" ); }});
        //dialogOpts["position"] = "center";
        //dialogOpts["height"] = "auto";
        //dialogOpts["width"] = "auto";

        dialogOpts["open"] = function() {
            if (noClose)
                $(this).closest(".ui-dialog").find(".ui-dialog-titlebar-close").hide();
            else
                $(".ui-widget-overlay").on("click", function() {
                    $("#tpDialog").dialog("close");
                });
            $("#tpDialog").on("keydown", "input", function(e) {
                if (e.which === 13)
                    $("#tpDialog").closest(".ui-dialog").find(".ui-dialog-buttonpane button:contains('OK')").click();
            });
        };
        $( "#tpDialog" ).dialog(dialogOpts);
    }

    function onChangeGenesClick(ev) {
    /* called when user clicks the "change" button in the gene list */
        var htmls = [];
        htmls.push("<p style='padding-bottom: 5px'>Enter a list of gene symbols, one per line:</p>");
        htmls.push("<textarea id='tpGeneListBox' class='form-control' style='height:320px'>");

        var geneFields = gCurrentDataset.preloadGenes.genes;
        for (var i = 0; i < geneFields.length; i++) {
            htmls.push(geneFields[i][1]+"\r\n");
        }
        htmls.push("</textarea>");
        //htmls.push("<p>");
        //htmls.push("<button style='float:center;' id='tpGeneDialogOk' class='ui-button ui-widget ui-corner-all'>OK</button>");
        //htmls.push("</div>");
        //htmls.push("</div>");
        var buttons = [{text:"OK", click:onGeneDialogOkClick}];
        showDialogBox(htmls, "Genes of interest", {height: 500, width:400, buttons:buttons});

        $('#tpGeneDialogOk').click ( onGeneDialogOkClick );
    }

    function onSetRadiusAlphaClick(ev) {
        let newRadius = parseFloat(getById('tpSizeInput').value);
        let newAlpha = 8-parseFloat(getById('tpAlphaInput').value);
        renderer.setRadiusAlpha(newRadius, newAlpha);
        renderer.drawDots();
    }

    function onGeneLoadComplete() {
        /* called when all gene expression vectors have been loaded */
        if(DEBUG) console.log("All genes complete");
        // Close the dialog box only if all genes were OK. The user needs to see the list of skipped genes
        if ( $( "#tpNotFoundGenes" ).length===0 ) {
            $("#tpDialog").dialog("close");
        }

        var cellIds = getSortedCellIds();

        // transform the data from tpLoadGeneExpr as gene -> list of values (one per cellId) to
        // newExprData cellId -> list of values (one per gene)

        // initialize an empty dict cellId = floats, one per gene
        var newExprData = {};
        var geneCount = gLoad_geneList.length;
        var cellIdCount = cellIds.length;
        for (var i = 0; i < cellIdCount; i++) {
            let cellId = cellIds[i];
            newExprData[cellId] = new Float32Array(gLoad_geneList); // XX or a = [] + a.length = x ?
        }

        // do the data transform
        var newGeneFields = [];
        var newDeciles = {};
        for (var geneI = 0; geneI < gLoad_geneList.length; geneI++) {
            var geneSym = gLoad_geneList[geneI];
            var geneInfo = gLoad_geneExpr[geneSym];

            var geneId = geneInfo[0];
            var geneVec = geneInfo[1];
            var deciles = geneInfo[2];
            newGeneFields.push( [geneSym, geneId] );
            newDeciles[geneSym] = deciles;

            for (var cellI = 0; cellI < cellIdCount; cellI++) {
                let cellId = cellIds[cellI];
                newExprData[cellId][geneI] = geneVec[cellI];
            }
        }

        gLoad_geneList = null;
        gLoad_geneExpr = null;

        gCurrentDataset.preloadExpr = {};
        gCurrentDataset.preloadExpr.genes = newGeneFields;
        gCurrentDataset.preloadExpr.cellExpr = newExprData;
        gCurrentDataset.preloadExpr.deciles = newDeciles;

    }

    function onGeneDialogOkClick(ev) {
    /* called the user clicks the OK button on the 'paste your genes' dialog box */
        var genes = $('#tpGeneListBox').val().replace(/\r\n/g, "\n").split("\n");
        $("#tpDialog").remove();

        gLoad_geneList = [];
        gLoad_geneExpr = {};

        var notFoundGenes = [];
        var baseUrl = gCurrentDataset.baseUrl;
        var url = cbUtil.joinPaths([baseUrl, "geneMatrix.tsv"]);
        var validCount = 0; // needed for progressbar later
        var matrixOffsets = gCurrentDataset.matrixOffsets;
        for (var i = 0; i < genes.length; i++) {
            var gene = genes[i];
            if (gene.length===0) // skip empty lines
                continue;
            if (!(gene in matrixOffsets))
                {
                notFoundGenes.push(gene);
                continue;
                }

            gLoad_geneList.push(gene);
            var offsetInfo = matrixOffsets[gene];
            var start = offsetInfo[0];
            var end = start+offsetInfo[1];
            jQuery.ajax( { url: url,
                headers: { Range: "bytes="+start+"-"+end } ,
                geneSymbol : gene,
                success: onReceiveExprLineProgress
            });
        }

        var htmls = [];
        htmls.push("<div id='tpGeneProgress'><div class='tpProgressLabel' id='tpProgressLabel'>Loading...</div></div>");

        if (notFoundGenes.length!==0) {
            htmls.push("<div id='tpNotFoundGenes'>Could not find the following gene symbols: ");
            htmls.push(notFoundGenes.join(", "));
            htmls.push("</div>");
            //htmls.push("<button style='float:center;' id='tpGeneDialogOk' class='ui-button ui-widget ui-corner-all'>OK</button>");
            //for (var i = 0; i < notFoundGenes.length; i++) {
                //htmls.push(notFoundGenes[i]);
            //}
            //htmls.push("<p>Could not find the following gene symbols:</p>");
            //showDialogBox(htmls, "Warning", 400);
        }

        var showOk = (notFoundGenes.length!==0);
        showDialogBox(htmls, "Downloading expression data", {width:350, showOk:true});

        var progressLabel = $( "#tpProgressLabel" );
        $("#tpGeneProgress").progressbar( {
              value: false,
              max  : gLoad_geneList.length
              });

    }

    function shortenRange(s) {
        /* reformat atac range chr1|start|end to chr1:10Mbp */
        var parts = s.split("|");
        return parts[0]+":"+prettyNumber(parts[1]);
    }

    function humanizeRange(s) {
        /* reformat atac range chr1|start|end to chr1:xxx-yyy */
        let ranges = s.split("+");
        let humanRanges = [];
        for (let oneRange of ranges) {
            var parts = oneRange.split("|");
            humanRanges.push( parts[0]+":"+parts[1]+"-"+parts[2] );
        }
        return humanRanges.join(" and ");
    }

    function htmlAddInfoIcon(htmls, helpText, placement) {
        /* add an info icon with some text to htmls */
        var iconHtml = '<svg style="width:13px;height:13px" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512"><!--! Font Awesome Pro 6.1.1 by @fontawesome - https://fontawesome.com License - https://fontawesome.com/license (Commercial License) Copyright 2022 Fonticons, Inc. --><path d="M256 0C114.6 0 0 114.6 0 256s114.6 256 256 256s256-114.6 256-256S397.4 0 256 0zM256 128c17.67 0 32 14.33 32 32c0 17.67-14.33 32-32 32S224 177.7 224 160C224 142.3 238.3 128 256 128zM296 384h-80C202.8 384 192 373.3 192 360s10.75-24 24-24h16v-64H224c-13.25 0-24-10.75-24-24S210.8 224 224 224h32c13.25 0 24 10.75 24 24v88h16c13.25 0 24 10.75 24 24S309.3 384 296 384z"/></svg>';
        var addAttrs = "";
        if (placement!==undefined)
            addAttrs = " data-placement='"+placement+"'"
        htmls.push("<span class='hasTooltip' title='"+helpText+"'"+addAttrs+">&nbsp;"+iconHtml+"</span>");
        return htmls;
    }

    function buildGeneTable(htmls, divId, title, subtitle, geneInfos, noteStr, helpText, idPrefix) {
    /* create gene expression info table. if htmls is null, update DIV with divId in-place. 
     * geneInfos is array of [gene, mouseover]. gene can be geneId+"|"+symbol. 
     * idPrefix is the prefix of the span ids, default tpGeneBarCell_. updateGeneTableColors() colors
     * the spans with the default prefix by expression, so use another one for a table that keeps its colors.
     * You must run activateTooltip(".hasTooltip") after adding the htmls.
     * */
        if (idPrefix===undefined)
            idPrefix = "tpGeneBarCell_";
        var doUpdate = false;
        if (htmls===null) {
            htmls = [];
            doUpdate = true;
        }

        var tableWidth = metaBarWidth;

        if (title) {
            htmls.push("<div style='margin-top:8px' id='"+divId+"_title'>");
            htmls.push("<div style='display: inline; padding-left:3px; font-weight:bold'>"+title+"</div>");
            if (helpText) {
                // https://fontawesome.com/icons/circle-info?s=solid
                htmls = htmlAddInfoIcon(htmls, helpText);
            }
            if (subtitle) {
                htmls.push('<div style="margin-top:6px" class="tpHint">');
                htmls.push(subtitle);
                htmls.push('</div>');
            }
            htmls.push("</div>"); // divId_title

        }

        if (doUpdate) {
            $('#'+divId).empty();
        }

        htmls.push("<div id='"+divId+"'>");

        if (geneInfos===undefined || geneInfos===null || geneInfos.length===0) {
            if (noteStr!==undefined && noteStr!==null)
                htmls.push("<div style='font-style:80%'>"+noteStr+"</div>");
            htmls.push("</div>");
            return;
        }

        var i = 0;
        while (i < geneInfos.length) {
            var geneInfo = geneInfos[i];
            var geneIdOrSym   = geneInfo[0];
            var mouseOver = geneInfo[1];

            // geneIdOrSym can be just the symbol (if we all we have is symbols) or geneId|symbol
            var internalId;
            var label;
            if (geneIdOrSym.indexOf("|")!==-1) {
                if (db.isAtacMode()) {
                    label = shortenRange(geneIdOrSym);
                    internalId = geneIdOrSym;
                    if (mouseOver) {
                        // inverse label <> mouseover for ATAC, much easier to read
                        label = mouseOver;
                    }
                    mouseOver = humanizeRange(geneIdOrSym);
                } else {
                    var parts = geneIdOrSym.split("|");
                    internalId = parts[0];
                    label = parts[1];
                }
            } else {
                internalId = geneIdOrSym;
                label = internalId;
            }

            if (mouseOver===undefined)
                mouseOver = internalId;

            var isHeatmap = db.conf.display === "heatmap";
            var titleAttr = isHeatmap ? "" : 'title="'+mouseOver+'"';
            var tooltipClass = isHeatmap ? "tpGeneBarCell" : "hasTooltip tpGeneBarCell";
            htmls.push('<span '+titleAttr+' style="width: fit-content;" data-geneId="'+internalId+'" id="'+idPrefix+onlyAlphaNum(internalId)+'" class="'+tooltipClass+'">'+label+'</span>');
            i++;
        }
        htmls.push("</div>"); // divId

        if (doUpdate) {
            $('#'+divId).html(htmls.join(""));
        }
    }

    function resizeGeneTableDivs(tableId) {
        /* the size of the DIVs in the gene table depends on the size of the longest DIV in pixels and we know that only once the table is shown. so resize here now */
        var tdEls = document.getElementById(tableId).querySelectorAll("span");
        var maxWidth = 0;
        var totalWidth = 0;
        for (var el of tdEls) {
            maxWidth = Math.max ( maxWidth, el.offsetWidth+2 ); // 2 pixel borders
            totalWidth = totalWidth + el.offsetWidth;
        }

        // if we have less than one row, make the cells cover the whole row, but limit the total size a little
        if (totalWidth < (metaBarWidth-(tdEls.length*6))) // 6 pixels for the borders = 2 + 2 + 2 for the selection border.
            maxWidth = Math.min(70, Math.floor(metaBarWidth/tdEls.length)-6);

        for (var el of tdEls) {
            el.style.minWidth = maxWidth+"px";
        }
    }

    function flattenMarkerData(rawData) {
    /* Normalize a marker JSON file to [{cellType, tissue?, label?, synonyms?, genes:[], geneMeta:{gene:{...}}}].
     * Supports 2-level (cellType -> gene) and 3-level (tissue -> cellType -> gene) formats.
     * Top-level keys that start with _ are not species: the optional "_cellTypes" has
     * {cellType: {label, synonyms}}, the long name of an abbreviated cell type and other names for it. */
        var result = [];
        var speciesData = null;
        for (var key in rawData) {
            if (key.charAt(0) !== "_") {
                speciesData = rawData[key];
                break;
            }
        }
        if (!speciesData) return result;
        var ctInfos = rawData._cellTypes || {};

        // Detect depth: check if first value's first sub-value has a 'source' key (2-level)
        // or is itself a nested object (3-level: tissue -> cellType -> gene)
        var firstVal = Object.values(speciesData)[0];
        if (!firstVal) return result;
        var firstSubVal = Object.values(firstVal)[0];
        var is2Level = (firstSubVal && typeof firstSubVal === 'object' && 'source' in firstSubVal);

        if (is2Level) {
            for (var cellType in speciesData) {
                result.push({cellType: cellType, genes: Object.keys(speciesData[cellType]),
                    geneMeta: speciesData[cellType]});
            }
        } else {
            for (var tissue in speciesData) {
                for (var cellType in speciesData[tissue]) {
                    result.push({cellType: cellType, tissue: tissue,
                        genes: Object.keys(speciesData[tissue][cellType]),
                        geneMeta: speciesData[tissue][cellType]});
                }
            }
        }
        for (var item of result) {
            var ctInfo = ctInfos[item.cellType];
            if (ctInfo) {
                item.label = ctInfo.label;
                item.synonyms = ctInfo.synonyms;
            }
        }
        return result;
    }

    function markerCellTypeMatches(item, lq) {
    /* true if the lowercase query lq is in the cell type name, its long label, a synonym or the tissue */
        var names = [item.cellType, item.label, item.tissue].concat(item.synonyms || []);
        for (var name of names)
            if (name && name.toLowerCase().indexOf(lq) !== -1)
                return true;
        return false;
    }

    function markerCellTypeHtml(item) {
    /* the cell type name for the marker lists, followed by its long label, if there is one */
        var html = item.cellType;
        if (item.label)
            html += " <span class='tpMarkerCtLabel'>" + htmlEscape(item.label) + "</span>";
        return html;
    }

    function markerCellTypeTitle(item) {
    /* plain-text title of a cell type, for the heading above its genes */
        var title = item.tissue ? item.tissue + " \u2192 " + item.cellType : item.cellType;
        if (item.label)
            title += " (" + item.label + ")";
        return title;
    }

    function buildMarkerSection(htmls) {
    /* Build the HTML for the "Marker Genes" section in the gene tab */
        var markerHelp = "Search curated marker gene databases to find known markers for a cell type. " +
            "Select a database, search for a cell type, then click it to show its marker genes. " +
            "Click any gene to color the plot by that gene.";

        htmls.push("<div style='margin-top:8px' id='tpMarkerSection_title'>");
        htmls.push("<div style='display:inline; padding-left:3px; font-weight:bold'>Marker Genes</div>");
        htmls = htmlAddInfoIcon(htmls, markerHelp);
        htmls.push("</div>"); // tpMarkerSection_title

        htmls.push("<div id='tpMarkerSection'>");

        htmls.push("<div id='tpMarkerNoDb' style='display:none' class='tpHint'>" +
            "No marker databases are available for this species.</div>");

        htmls.push("<div id='tpMarkerDbDiv' style='margin-top:4px; display:none'>");
        htmls.push("<button id='tpMarkerBrowseBtn' style='display:none'>Browse</button>");
        htmls.push("</div>");

        htmls.push("</div>"); // tpMarkerSection
    }

    function getDatasetSpecies() {
    /* Return "human", "mouse", etc. from db.conf.organisms, or null if unrecognized */
        // newer datasets keep the organism under 'facets', older ones at the top level
        var orgs = db.conf.organisms;
        if (!orgs && db.conf.facets)
            orgs = db.conf.facets.organisms;
        if (!orgs || orgs.length === 0) return null;
        var s = orgs[0].toLowerCase();
        if (s.indexOf("sapiens") !== -1 || s.indexOf("human") !== -1) return "human";
        if (s.indexOf("musculus") !== -1 || s.indexOf("mouse") !== -1) return "mouse";
        return null;
    }

    function loadMarkerIndex() {
    /* Load markers/index.json, filter by dataset species, and show the Browse button if available */
        // without an md5 (old index.html, or a dataRoot), use a random cache-buster
        var buster = gMarkerMd5 || String(Date.now());
        cbUtil.loadJson(cbUtil.dataUrl("downloads/markers/index.json")+"?"+buster, function(indexData) {
            if (!indexData) return;

            var dsSpecies = getDatasetSpecies();
            var hasOrganisms = db.conf.organisms && db.conf.organisms.length > 0;

            var filtered;
            // species "any": a list with genes of several species, gene names are matched ignoring case
            if (dsSpecies) {
                // Recognized species — show only matching databases
                filtered = indexData.filter(function(d) { return d.species === dsSpecies || d.species === "any"; });
            } else if (hasOrganisms) {
                // Organism is set but not recognized (e.g. zebrafish) — only the lists for any species
                filtered = indexData.filter(function(d) { return d.species === "any"; });
            } else {
                // No organism info at all — show everything
                filtered = indexData;
            }

            if (filtered.length === 0) {
                $("#tpMarkerNoDb").show();
                return;
            }

            gMarkerBrowseIndexData = filtered;
            $("#tpMarkerDbDiv").show();
            $("#tpMarkerBrowseBtn").show();
        }, true); // silent=true
    }

    function markerDbFetchUrl(url) {
    /* url is a dropdown value "downloads/markers/<file>". Return the URL to load it from, with
     * dataRoot and the file's md5 from index.json as the cache-buster */
        var fetchUrl = cbUtil.dataUrl(url);
        for (var entry of gMarkerBrowseIndexData || [])
            if ("downloads/markers/" + entry.name === url && entry.md5)
                return fetchUrl + "?" + entry.md5;
        return fetchUrl;
    }

    function onMarkerDbChange() {
    /* Called when the user selects a marker database */
        var url = document.getElementById("tpMarkerDbSelect").value;
        $("#tpMarkerSearchDiv").hide();
        $("#tpMarkerCellTypeList").hide().empty();
        $("#tpMarkerGeneDisplay").hide();
        $("#tpMarkerSearchBox").val("");
        gMarkerCellTypes = null;
        if (!url) return;

        // url is the dropdown's value, a plain "downloads/markers/<file>" key that
        // is also matched against the index in updateMarkerBrowseLinks(). Keep it
        // unprefixed and add dataRoot only here, at the fetch.
        cbUtil.loadJson(markerDbFetchUrl(url), function(rawData) {
            if (!rawData) return;
            gMarkerCellTypes = flattenMarkerData(rawData);
            addDatasetCounts(gMarkerCellTypes);
            gMarkerDbUrl = url;
            $("#tpMarkerSearchDiv").show();
        });
    }

    function filterMarkerCellTypes(query) {
    /* Filter cell types by query string and update the results list */
        if (!gMarkerCellTypes || !query || query.length < 2) {
            $("#tpMarkerCellTypeList").hide().empty();
            return;
        }
        var lq = query.toLowerCase();
        var matches = gMarkerCellTypes.filter(function(item) {
            return markerCellTypeMatches(item, lq);
        });

        var listDiv = $("#tpMarkerCellTypeList");
        if (matches.length === 0) {
            listDiv.html("<div style='font-style:italic; font-size:11px; padding:2px'>No cell types found</div>").show();
            return;
        }

        var htmls = [];
        for (var i = 0; i < matches.length; i++) {
            var item = matches[i];
            var label = (item.tissue ? item.tissue + " \u2192 " : "") + markerCellTypeHtml(item);
            var idx = gMarkerCellTypes.indexOf(item);
            var dsCount = item._dsCount !== undefined ? item._dsCount : item.genes.length;
            htmls.push("<div class='tpMarkerCellTypeItem' data-idx='" + idx + "' " +
                "title='" + dsCount + " marker genes in dataset'>" +
                label + " <span style='color:#999; font-size:10px'>(" + dsCount + ")</span></div>");
        }
        listDiv.html(htmls.join("")).show();

        listDiv.find(".tpMarkerCellTypeItem").click(function() {
            var idx = parseInt($(this).attr("data-idx"));
            showMarkerGenesForCellType(gMarkerCellTypes[idx]);
        });
    }

    function showMarkerGenesForCellType(item) {
    /* Show marker genes for the given cell type as clickable gene cells.
     * Filters to only genes present in the current dataset's expression matrix. */
        var titleText = markerCellTypeTitle(item);

        var htmls = [];
        var nTotal = 0;
        for (var i = 0; i < item.genes.length; i++) {
            var gene = item.genes[i];
            if (!gene) continue;
            nTotal++;
            // Resolve to the canonical ID in this dataset (case-insensitive match).
            // Use the resolved form so that colorByLocus() can find it in geneOffsets.
            var resolvedGene = gene;
            if (db.geneSyns) {
                var geneIds = db.findGenesExact(gene);
                if (geneIds.length === 0) continue;
                resolvedGene = geneIds[0];
            }
            // Build tooltip from per-gene metadata fields
            var tooltipParts = [];
            var meta = item.geneMeta ? item.geneMeta[gene] : null;
            if (meta) {
                for (var key in meta) {
                    var val = meta[key];
                    if (!val) continue;
                    tooltipParts.push(key + ": " + val);
                }
            }
            var tooltip = tooltipParts.join(" | ").replace(/"/g, "&quot;");
            htmls.push('<span title="' + tooltip + '" data-geneId="' + resolvedGene + '" ' +
                'id="tpGeneBarCell_' + onlyAlphaNum(resolvedGene) + '" ' +
                'class="hasTooltip tpGeneBarCell" style="cursor:pointer">' + resolvedGene + '</span>');
        }

        var subtitle = titleText;
        if (db.geneSyns && htmls.length < nTotal)
            subtitle += " (" + htmls.length + "\u202f/\u202f" + nTotal + " in dataset)";
        $("#tpMarkerGeneTitle").text(subtitle);

        $("#tpMarkerGeneDisplay").show();
        if (htmls.length === 0) {
            $("#tpMarkerGenes").html("<div style='font-style:italic; font-size:11px; padding:2px 0'>No marker genes found in this dataset.</div>");
        } else {
            $("#tpMarkerGenes").html(htmls.join(""));
            $("#tpMarkerGenes .tpGeneBarCell").click(onGeneClick);
            resizeGeneTableDivs("tpMarkerGenes");
            activateTooltip(".hasTooltip");
        }
    }

    function addDatasetCounts(cellTypes, onDone) {
    /* Pre-compute per-item count of genes present in the current dataset's expression matrix.
     * Stores result as item._dsCount. Falls back to total gene count if matrix not yet loaded.
     * Processes in batches with setTimeout yields to keep the UI responsive on large databases.
     * Calls onDone (if given) when the full array has been processed. */
        if (!db.geneSyns) {
            for (var k = 0; k < cellTypes.length; k++) {
                cellTypes[k]._dsCount = cellTypes[k].genes.length;
            }
            if (onDone) onDone();
            return;
        }

        // Set-based membership check is O(1) per gene, vs. O(N) for findGenesExact's linear scan.
        // The geneSyns array entries are [synonymLowercase, geneId], so the synonyms are already lowercased.
        var geneSet = new Set();
        for (var s = 0; s < db.geneSyns.length; s++) geneSet.add(db.geneSyns[s][0]);

        var batchSize = 100;
        var i = 0;
        function processBatch() {
            var end = Math.min(i + batchSize, cellTypes.length);
            for (; i < end; i++) {
                var item = cellTypes[i];
                var count = 0;
                for (var j = 0; j < item.genes.length; j++) {
                    var g = item.genes[j];
                    if (g && geneSet.has(g.toLowerCase())) count++;
                }
                item._dsCount = count;
            }
            if (i < cellTypes.length) {
                setTimeout(processBatch, 0);
            } else if (onDone) {
                onDone();
            }
        }
        processBatch();
    }

    function deferIdle(fn) {
    /* Run fn during the next idle period, or on next tick if requestIdleCallback isn't supported. */
        if (window.requestIdleCallback) window.requestIdleCallback(fn);
        else setTimeout(fn, 0);
    }

    function buildMarkerBrowseTree(cellTypes, query) {
    /* Build the collapsible tree HTML for the browse popup. Returns an HTML string.
     * Groups by tissue for 3-level databases; flat list for 2-level. */
        if (!cellTypes || cellTypes.length === 0)
            return "<div style='font-style:italic; font-size:11px; padding:4px'>No cell types available.</div>";

        var lq = query ? query.toLowerCase() : "";
        var filtered = (lq.length >= 1) ? cellTypes.filter(function(item) {
            return markerCellTypeMatches(item, lq);
        }) : cellTypes;

        if (filtered.length === 0)
            return "<div style='font-style:italic; font-size:11px; padding:4px'>No cell types match.</div>";

        var htmls = [];
        var hasTissue = filtered.some(function(item) { return !!item.tissue; });

        if (hasTissue) {
            var byTissue = {};
            var tissueOrder = [];
            for (var i = 0; i < filtered.length; i++) {
                var tissue = filtered[i].tissue || "(other)";
                if (!byTissue[tissue]) {
                    byTissue[tissue] = [];
                    tissueOrder.push(tissue);
                }
                byTissue[tissue].push(filtered[i]);
            }
            tissueOrder.sort();
            var autoOpen = (lq.length > 0 || tissueOrder.length <= 5);
            for (var t = 0; t < tissueOrder.length; t++) {
                var tName = tissueOrder[t];
                var items = byTissue[tName];
                htmls.push("<details" + (autoOpen ? " open" : "") + " class='tpMarkerBrowseTissue'>");
                htmls.push("<summary class='tpMarkerBrowseTissueSummary'>" + tName +
                    " <span style='color:#999; font-size:10px'>(" + items.length + ")</span></summary>");
                for (var j = 0; j < items.length; j++) {
                    var item = items[j];
                    var idx = cellTypes.indexOf(item);
                    var dsCount = item._dsCount !== undefined ? item._dsCount : item.genes.length;
                    htmls.push("<div class='tpMarkerBrowseCt' data-idx='" + idx + "'>" +
                        markerCellTypeHtml(item) + " <span style='color:#999; font-size:10px'>(" + dsCount + ")</span></div>");
                }
                htmls.push("</details>");
            }
        } else {
            for (var i = 0; i < filtered.length; i++) {
                var item = filtered[i];
                var idx = cellTypes.indexOf(item);
                var dsCount = item._dsCount !== undefined ? item._dsCount : item.genes.length;
                htmls.push("<div class='tpMarkerBrowseCt' data-idx='" + idx + "'>" +
                    markerCellTypeHtml(item) + " <span style='color:#999; font-size:10px'>(" + dsCount + ")</span></div>");
            }
        }
        return htmls.join("");
    }

    function updateMarkerBrowseTree(query) {
    /* Rebuild the browse popup tree HTML with optional filter, and wire click events */
        var treeDiv = $("#tpMarkerBrowseTree");
        if (!gMarkerBrowseCellTypes) { treeDiv.empty(); return; }
        treeDiv.html(buildMarkerBrowseTree(gMarkerBrowseCellTypes, query));
        treeDiv.find(".tpMarkerBrowseCt").click(function() {
            treeDiv.find(".tpMarkerBrowseCt").removeClass("tpMarkerBrowseCtSelected");
            $(this).addClass("tpMarkerBrowseCtSelected");
            var idx = parseInt($(this).attr("data-idx"));
            gMarkerBrowseSelectedIdx = idx;
            showMarkerBrowseGenes(gMarkerBrowseCellTypes[idx]);
        });
    }

    function restoreMarkerBrowseSelection() {
    /* Re-highlight and re-display the last selected cell type in the browse popup tree */
        if (gMarkerBrowseSelectedIdx === null || !gMarkerBrowseCellTypes) return;
        var treeDiv = $("#tpMarkerBrowseTree");
        var el = treeDiv.find(".tpMarkerBrowseCt[data-idx='" + gMarkerBrowseSelectedIdx + "']");
        if (!el.length) return;
        el.addClass("tpMarkerBrowseCtSelected");
        el.closest("details").prop("open", true); // ensure the tissue group is expanded
        el[0].scrollIntoView({block: "nearest"});
        showMarkerBrowseGenes(gMarkerBrowseCellTypes[gMarkerBrowseSelectedIdx]);
    }

    function showMarkerBrowseGenes(item) {
    /* Show marker genes for a cell type in the browse popup right panel */
        var titleText = markerCellTypeTitle(item);
        var htmls = [];
        var resolvedGenes = [];
        var nTotal = 0;
        for (var i = 0; i < item.genes.length; i++) {
            var gene = item.genes[i];
            if (!gene) continue;
            nTotal++;
            var resolvedGene = gene;
            if (db.geneSyns) {
                var geneIds = db.findGenesExact(gene);
                if (geneIds.length === 0) continue;
                resolvedGene = geneIds[0];
            }
            resolvedGenes.push(resolvedGene);
            var tooltipParts = [];
            var meta = item.geneMeta ? item.geneMeta[gene] : null;
            if (meta) {
                for (var key in meta) {
                    var val = meta[key];
                    if (!val) continue;
                    tooltipParts.push(key + ": " + val);
                }
            }
            var tooltip = tooltipParts.join(" | ").replace(/"/g, "&quot;");
            htmls.push('<span title="' + tooltip + '" data-geneId="' + resolvedGene + '" ' +
                'id="tpBrowseGeneCell_' + onlyAlphaNum(resolvedGene) + '" ' +
                'class="hasTooltip tpGeneBarCell" style="cursor:pointer">' + resolvedGene + '</span>');
        }
        var subtitle = titleText;
        if (db.geneSyns && htmls.length < nTotal)
            subtitle += " (" + htmls.length + "\u202f/\u202f" + nTotal + " in dataset)";
        $("#tpMarkerBrowseGeneTitle").text(subtitle);

        var colorAllBtn = $("#tpMarkerBrowseColorAll");
        if (resolvedGenes.length > 0) {
            colorAllBtn.show().off("click").on("click", (function(genes) {
                return function() { colorByMultiGenes(genes, genes); };
            })(resolvedGenes.slice()));
            $("#tpMarkerBrowseAddFav").text("Add to favorite genes").show().off("click").on("click", (function(genes) {
                return function() {
                    let added = favGenesAdd(genes);
                    if (added===null)
                        alert("Could not save the favorite genes: this web browser does not allow this page to store data.");
                    else {
                        $(this).text(added===0 ? "Already in favorites" : "Added "+added+" to favorites");
                        $("#tpMarkerBrowseReplaceFav").text("Replace favorite genes with these");
                    }
                };
            })(resolvedGenes.slice()));
            $("#tpMarkerBrowseReplaceFav").text("Replace favorite genes with these").show().off("click").on("click", (function(genes) {
                return function() {
                    let count = favGenesAdd(genes, true);
                    if (count===null)
                        alert("Could not save the favorite genes: this web browser does not allow this page to store data.");
                    else {
                        $(this).text("Favorites replaced, "+count+" genes");
                        $("#tpMarkerBrowseAddFav").text("Add to favorite genes");
                    }
                };
            })(resolvedGenes.slice()));
        } else {
            colorAllBtn.hide();
            $("#tpMarkerBrowseAddFav").hide();
            $("#tpMarkerBrowseReplaceFav").hide();
        }

        if (htmls.length === 0) {
            $("#tpMarkerBrowseGenes").html("<div style='font-style:italic; font-size:11px; padding:2px 0'>No marker genes found in this dataset.</div>");
        } else {
            $("#tpMarkerBrowseGenes").html(htmls.join(""));
            $("#tpMarkerBrowseGenes .tpGeneBarCell").click(onGeneClick);
            resizeGeneTableDivs("tpMarkerBrowseGenes");
            activateTooltip(".hasTooltip");
        }
    }

    function updateMarkerBrowseLinks(url) {
    /* Update the database/paper links below the popup dropdown for the selected database URL */
        var linksDiv = $("#tpMarkerBrowseLinks");
        if (!url || !gMarkerBrowseIndexData) { linksDiv.empty(); return; }
        var entry = null;
        for (var i = 0; i < gMarkerBrowseIndexData.length; i++) {
            if ("downloads/markers/" + gMarkerBrowseIndexData[i].name === url) {
                entry = gMarkerBrowseIndexData[i];
                break;
            }
        }
        if (!entry) { linksDiv.empty(); return; }
        var parts = [];
        if (entry.dbUrl)    parts.push("<a class='link' href='" + entry.dbUrl + "' target='_blank'>Database ↗</a>");
        if (entry.paperUrl) parts.push("<a class='link' href='" + entry.paperUrl + "' target='_blank'>Paper ↗</a>");
        linksDiv.html(parts.join(" &nbsp;&middot;&nbsp; "));
    }

    function onMarkerBrowseClick() {
    /* Open the marker database browser popup */
        if (!gMarkerBrowseIndexData || gMarkerBrowseIndexData.length === 0) return;

        var htmls = [];
        htmls.push("<div style='display:flex; height:100%; gap:8px'>");

        // Left panel: database selector, links, search filter, collapsible tree
        htmls.push("<div style='width:38%; display:flex; flex-direction:column; min-width:0'>");
        htmls.push("<select id='tpMarkerBrowseDbSelect' style='width:100%; font-size:12px; margin-bottom:3px'>");
        htmls.push("<option value=''>Select a database...</option>");
        for (var i = 0; i < gMarkerBrowseIndexData.length; i++) {
            var entry = gMarkerBrowseIndexData[i];
            htmls.push("<option value='downloads/markers/" + entry.name + "'>" + entry.label + "</option>");
        }
        htmls.push("</select>");
        htmls.push("<div id='tpMarkerBrowseLinks' style='font-size:11px; color:#555; margin-bottom:5px; min-height:16px'></div>");
        // the X button clears the filter, it is only shown when there is text
        htmls.push("<div style='position:relative; margin-bottom:4px'>");
        htmls.push("<input type='text' id='tpMarkerBrowseSearch' class='form-control' " +
            "style='font-size:12px; height:28px; padding-right:26px' placeholder='Filter cell types...'>");
        htmls.push("<button type='button' id='tpMarkerBrowseSearchClear' title='Clear the filter' aria-label='Clear the filter' " +
            "style='display:none; position:absolute; right:3px; top:3px; width:22px; height:22px; padding:0; border:none; " +
            "background:transparent; color:#777; font-size:18px; line-height:20px; cursor:pointer'>&times;</button>");
        htmls.push("</div>");
        htmls.push("<div id='tpMarkerBrowseTree' style='flex:1; overflow-y:auto; border:1px solid #ddd; " +
            "border-radius:3px; padding:2px'></div>");
        htmls.push("</div>");

        // Right panel: gene title + color-all button + gene cells
        htmls.push("<div style='width:62%; display:flex; flex-direction:column; min-width:0'>");
        // title on its own line, the buttons below it
        htmls.push("<div style='display:flex; flex-wrap:wrap; align-items:baseline; gap:6px; margin-bottom:6px'>");
        htmls.push("<div id='tpMarkerBrowseGeneTitle' style='font-size:11px; font-style:italic; color:#555; " +
            "flex:1 1 100%'>Select a cell type to view its marker genes.</div>");
        htmls.push("<button id='tpMarkerBrowseColorAll' class='tpButton' " +
            "style='font-size:13px; padding:2px 8px; white-space:nowrap; display:none'>Color by sum of all below</button>");
        htmls.push("<button id='tpMarkerBrowseAddFav' class='tpButton' " +
            "style='font-size:13px; padding:2px 8px; white-space:nowrap; display:none'>Add to favorite genes</button>");
        htmls.push("<button id='tpMarkerBrowseReplaceFav' class='tpButton' " +
            "style='font-size:13px; padding:2px 8px; white-space:nowrap; display:none'>Replace favorite genes with these</button>");
        htmls.push("</div>");
        htmls.push("<div id='tpMarkerBrowseGenes'></div>");
        htmls.push("</div>");

        htmls.push("</div>"); // flex container

        showDialogBox(htmls, "Browse Marker Gene Databases", {width: 900, height: 600});

        // Wire the database selector change
        var browseSearchTimer = null;
        $("#tpMarkerBrowseDbSelect").change(function() {
            var url = $(this).val();
            gMarkerBrowseCellTypes = null;
            gMarkerBrowseSelectedUrl = url || null;
            gMarkerBrowseSelectedIdx = null;
            $("#tpMarkerBrowseSearch").val("");
            $("#tpMarkerBrowseSearchClear").hide();
            $("#tpMarkerBrowseGeneTitle").text("Select a cell type to view its marker genes.");
            $("#tpMarkerBrowseGenes").empty();
            $("#tpMarkerBrowseColorAll").hide();
            $("#tpMarkerBrowseAddFav").hide();
            $("#tpMarkerBrowseReplaceFav").hide();
            updateMarkerBrowseLinks(url);
            if (!url) { $("#tpMarkerBrowseTree").empty(); return; }
            $("#tpMarkerBrowseTree").html("<div style='font-style:italic; font-size:11px; padding:4px'>Loading...</div>");
            cbUtil.loadJson(markerDbFetchUrl(url), function(rawData) {
                if (!rawData) return;
                gMarkerBrowseCellTypes = flattenMarkerData(rawData);
                // Render immediately with fallback (total-gene) counts so the dialog is interactive.
                updateMarkerBrowseTree("");
                // Compute per-dataset counts in the background, then refresh the tree once they're in.
                deferIdle(function() {
                    addDatasetCounts(gMarkerBrowseCellTypes, function() {
                        if (gMarkerBrowseCellTypes) updateMarkerBrowseTree($("#tpMarkerBrowseSearch").val() || "");
                    });
                });
            });
        });

        // Wire the search/filter input
        $("#tpMarkerBrowseSearch").on("input", function() {
            clearTimeout(browseSearchTimer);
            var q = $(this).val();
            $("#tpMarkerBrowseSearchClear").toggle(q !== "");
            browseSearchTimer = setTimeout(function() { updateMarkerBrowseTree(q); }, 200);
        });
        $("#tpMarkerBrowseSearchClear").click(function() {
            clearTimeout(browseSearchTimer);
            $("#tpMarkerBrowseSearch").val("").focus();
            $(this).hide();
            updateMarkerBrowseTree("");
            restoreMarkerBrowseSelection(); // keep the selected cell type highlighted and in view
        });

        // Restore previous browse state; fall back to mirroring the main panel on first open
        if (gMarkerBrowseSelectedUrl && gMarkerBrowseCellTypes) {
            $("#tpMarkerBrowseDbSelect").val(gMarkerBrowseSelectedUrl);
            updateMarkerBrowseLinks(gMarkerBrowseSelectedUrl);
            updateMarkerBrowseTree("");
            restoreMarkerBrowseSelection();
        } else if (gMarkerBrowseSelectedUrl && !gMarkerBrowseCellTypes) {
            // Data was cleared (shouldn't normally happen); reload
            $("#tpMarkerBrowseDbSelect").val(gMarkerBrowseSelectedUrl);
            updateMarkerBrowseLinks(gMarkerBrowseSelectedUrl);
            $("#tpMarkerBrowseTree").html("<div style='font-style:italic; font-size:11px; padding:4px'>Loading...</div>");
            cbUtil.loadJson(cbUtil.dataUrl(gMarkerBrowseSelectedUrl), function(rawData) {
                if (!rawData) return;
                gMarkerBrowseCellTypes = flattenMarkerData(rawData);
                updateMarkerBrowseTree("");
                restoreMarkerBrowseSelection();
                deferIdle(function() {
                    addDatasetCounts(gMarkerBrowseCellTypes, function() {
                        if (!gMarkerBrowseCellTypes) return;
                        updateMarkerBrowseTree($("#tpMarkerBrowseSearch").val() || "");
                        restoreMarkerBrowseSelection();
                    });
                });
            });
        }
    }

    function likeEmptyString(label) {
    /* some special values like "undefined" and empty string get colored in grey  */
        return (label===null || label.trim()==="" || label==="none" || label==="None" || label==="unknown" ||
            label==="nd" || label==="n.d." ||
            label==="Unknown" || label==="NaN" || label==="NA" || label==="undefined" || label==="Na");
    }

    function numMetaToBinInfo(fieldInfo) {
        /* convert a numeric meta field info to look like gene expression info for the legend:
         * an array of [start, end, count] */
        var binInfo = [];
        var binMethod = fieldInfo.binMethod;
        if (binMethod==="uniform") {
            // old method, not used anymore
            let binMin = fieldInfo.minVal;
            var stepSize = fieldInfo.stepSize;
            let binCounts = fieldInfo.binCounts;
            let binCount = fieldInfo.binCounts.length;
            for (var i=0; i<binCount; i++) {
                binInfo.push( [binMin, binMin+stepSize, binCounts[i]] );
                binMin+=stepSize;
            }
        } else if (binMethod==="quantiles") {
            // newer method for pre-quantified fields
            let binMin = fieldInfo.minVal;
            let breaks = fieldInfo.breaks;
            let binCounts = fieldInfo.binCounts;
            let binCountsLen = fieldInfo.binCounts.length;
            let binIdx = 0;
            if (breaks[0]==="Unknown") {
                binInfo.push( ["Unknown", "Unknown", binCounts[0]] );
                binIdx = 1;
            }

            for (; binIdx<binCountsLen; binIdx++) {
                let binMin = breaks[binIdx];
                let binMax = breaks[binIdx+1];
                let binCount = binCounts[binIdx];
                binInfo.push( [binMin, binMax, binCount] );
            }
        }
        else if (binMethod==="raw") {
            // no binning was done at all, this happens when there are not enough distinct values
            let values = fieldInfo.values;
            let binCounts = fieldInfo.binCounts;
            for (let i=0; i<values.length; i++) {
                let value = values[i];
                let valCount = binCounts[i];
                binInfo.push( [value, value, valCount] );
            }
        }
        else
            // these days, we don't pre-quantify anymore. The binning is done on the client now
            // and the meta loading function adds the bin info to the field info object
            //alert("invalid value for meta field binMethod: "+binMethod);
            binInfo = fieldInfo.binInfo;

        return binInfo;
    }

    function getFieldColors(metaInfo) {
        /* return a list with the color codes for a field, taking into account field type and cart settings */

        let palName = metaInfo.ui.palette;
        let colCount;
        if (!palName)
            if (metaInfo.type==="int" || metaInfo.type==="float") {
                palName = datasetGradPalette;
                colCount = exprBinCount+1; // +1 because <unknown> is a special bin
            }
            else {
                palName = cDefQualPalette;
                colCount = metaInfo.valCounts.length;
            }

        var colors = makeColorPalette(palName, colCount);

        let colOverrides = metaInfo.ui.colors;
        if (colOverrides)
            for (let i=0; i<colOverrides.length; i++)
                if (colOverrides[i])
                    colors[i] = colOverrides[i];

        return colors;
    }

    function makeLegendMeta(metaInfo, sortBy) {
    /* Build a new legend object and return it */
        var legend = {};
        legend.type = "meta";
        legend.titleHover = null;

        legend.title = metaInfo.label.replace(/_/g, " ");
        legend.metaInfo = metaInfo;

        // numeric meta fields are a special case
        if (metaInfo.type==="int" || metaInfo.type==="float") {
            var binInfo = numMetaToBinInfo(metaInfo);
            legend.rows = makeLegendRowsNumeric(binInfo);
            legend.rowType = "range";
            legendSetPalette(legend, "default");
            return legend;
        }

        if (metaInfo.diffValCount > MAXCOLORCOUNT) {
            warn("This field has "+metaInfo.diffValCount+" different values. Coloring on a "+
                "field that has more than "+MAXCOLORCOUNT+" different values is not supported.");
            return null;
        }

        // we are going to sort this list later, so we need to keep track of what the original
        // index in the list was, as every meta data value is stored by its index, not
        // its label: [2] is the original index. Sort a copy: metaInfo.valCounts must stay in
        // the original order, as findMetaValIndex() and the Find cells dialog look values up by index
        var metaCounts = metaInfo.valCounts.map(function(vc, valIdx) { return [vc[0], vc[1], valIdx]; });

        var oldSortBy = getFromUrl("SORT");
        // URL overrides default value
        if (sortBy===undefined && oldSortBy!==undefined)
            sortBy = oldSortBy;

        // default sorting can be specfied with "sortBy" in cellbrowser.conf
        if (sortBy===undefined && metaInfo.sortBy)
            sortBy = metaInfo.sortBy;
        if (sortBy!==undefined && sortBy!=="freq" && sortBy!=="name" && sortBy!=="none") {
            alert("sortBy is '"+cleanString(sortBy)+' but it can only be "freq" or "name"');
            sortBy = undefined;
        }

        var fieldName = metaInfo.label;

        // force field names that look like "cluster" to a rainbow palette
        // even if they are numbers
        if (sortBy===undefined) {
            // should cluster fields be sorted by their name
            if (metaInfo.type==="float" || metaInfo.type==="int" || (metaCounts.length > 60))
                // long lists are easier to grasp if they're sorted by name
                sortBy = "name";
            else if (fieldName.indexOf("luster") || fieldName.indexOf("ouvain") || fieldName.indexOf("res."))
                sortBy = "count";
            else
                sortBy = "count";
        }

        // sort like numbers if the strings are mostly numbers, otherwise sort like strings
        var sortResult = sortPairsBy(metaCounts, sortBy);
        var countListSorted = sortResult.list;

        var useGradient = (metaInfo.type==="float" || metaInfo.type==="int");

        var rows = [];
        var shortLabels = metaInfo.ui.shortLabels;
        var longLabels = metaInfo.ui.longLabels;
        for (var legRowIdx = 0; legRowIdx < countListSorted.length; legRowIdx++) {
            var legRowInfo = countListSorted[legRowIdx];
            let valIdx = legRowInfo[2]; // index of the original value in metaInfo.valCounts, before we sorted
            var label = shortLabels[valIdx];

            var desc  = null;
            if (longLabels)
                desc  = longLabels[valIdx];

            // first use the default palette, then try to get from URL
            var count = legRowInfo[1];
            var uniqueKey = label;
            if (uniqueKey==="")
                uniqueKey = "_EMPTY_";

            var color = null;
            // default any color that looks like "NA" or "undefined" to grey
            if (likeEmptyString(label))
                color = cNullColor;
            // override any color with the color specified in the current URL
            var savKey = COL_PREFIX+uniqueKey;
            color = getFromUrl(savKey, color);

            rows.push( {
                "color": color,
                "defColor": color,
                "label": label,
                "count": count,
                "intKey":valIdx,
                "strKey":uniqueKey,
                "longLabel" : desc,
                "orderKey" : 0,
            } );
        }

        legend.rows = rows;
        legend.isSortedByName = sortResult.isSortedByName;
        legend.rowType = "category";
        legend.selectionDirection = "all";
        legendSetPalette(legend, "default");
        return legend;
    }

    function legendSetTitle(label) {
        $('#tpLegendTitle').text(label);
    }

    function buildLegendForMeta(metaInfo) {
    /* build the gLegend for a meta field */
        var legend = makeLegendMeta(metaInfo);
        if (legend===null)
            return;

        var metaIdx = db.fieldNameToIndex(metaInfo.name);
        $('.tpMetaBox').removeClass('tpMetaSelect');
        $('.tpMetaValue').removeClass('tpMetaValueSelect');
        $('#tpMetaBox_'+metaIdx).addClass('tpMetaSelect');
        $('#tpMeta_'+metaIdx).addClass('tpMetaValueSelect');
        $('.tpGeneBarCell').removeClass('tpGeneBarCellSelected');
        //$('#tpLegendTitle').text(legend.metaInfo.label.replace(/_/g, " "));
        legendSetTitle(legend.metaInfo.label.replace(/_/g, " "));

        return legend;
    }

    function onMetaClick (event) {
    /* called when user clicks a meta data field or label */
        var fieldName = event.target.dataset.fieldName;
        if (isNaN(fieldName)) {
            // try up one level in the DOM tree, in case the user clicked the little child div in the meta list
            fieldName = event.target.parentElement.dataset.fieldName;
        }
        setColorByDropdown(fieldName);
        colorByMetaField(fieldName);
    }

    function addMetaTipBar(htmls, valFrac, valStr, valFracCategory) {
        /* add another bar to a simple histogram built from divs */
        htmls.push("<div>&nbsp;");
        htmls.push("<div class='tpMetaTipPerc'>"+(100*valFrac).toFixed(1)+"%</div>");
        htmls.push("<div class='tpMetaTipName'>"+valStr);
        if (valFracCategory !== undefined) {
            htmls.push(" <small>(" + (100 * valFracCategory).toFixed(1) + "% of all cells with this value)</small>");
        }
        htmls.push("</div>");
        //htmls.push("<span class='tpMetaTipCount'>"+valCount+"</span>");
        var pxSize = (valFrac * metaTipWidth).toFixed(0);
        htmls.push("<div style='width:"+pxSize+"px' class='tpMetaTipBar'>&nbsp</div>");
        htmls.push("</div>");
    }

    function binInfoToValCounts(binInfo) {
        /* given an array of (start, end, count), return an array of (label, count) */
        var valCounts = [];

        for (var binIdx = 0; binIdx < binInfo.length; binIdx++) {
            var binMin = binInfo[binIdx][0];
            var binMax = binInfo[binIdx][1];
            var count  = binInfo[binIdx][2];
            var label = labelForBinMinMax(binMin, binMax);
            valCounts.push( [label, count] );
        }
        return valCounts;
    }

    function buildMetaTip(metaInfo, valHist, htmls) {
        /* build the content of the tooltip that summarizes the multi selection */
        var valCounts = metaInfo.valCounts;
        var shortLabels = metaInfo.ui.shortLabels;
        if (valCounts===undefined)  // for client-side discretized fields, we have to discretize first
            valCounts = binInfoToValCounts(metaInfo.binInfo);

        var otherCount = 0;
        var totalSum = 0;
        for (var i = 0; i < valHist.length; i++) {
            var valInfo  = valHist[i];
            var valCount = valInfo[0];
            var valFrac  = valInfo[1];
            var valIdx   = valInfo[2];
            var valFracCategory = valInfo[3];
            //var valStr   = valCounts[valIdx][0]; // 0 = label, 1 = count
            var label   = shortLabels[valIdx];

            totalSum += valCount;
            // only show the top values, summarize everything else into "other"
            if (i > HISTOCOUNT) {
                otherCount += valCount;
                continue;
            }

            if (label==="")
                label = "<span style='color:indigo'>"+stringEmptyLabel("")+"</span>";
            addMetaTipBar(htmls, valFrac, label, valFracCategory);
        }

        if (otherCount!==0) {
            var otherFrac = (otherCount / totalSum);
            addMetaTipBar(htmls, otherFrac, "<span style='color:indigo'>(other)</span>");
        }
        return htmls;
    }

    function metaInfoFromElement(target) {
        /* get the metaInfo object given a DOM element  */
        if (target.dataset.fieldName === undefined)
            target = target.parentNode;
        if (target.dataset.fieldName === undefined)
            target = target.parentNode;
        var fieldName = target.dataset.fieldName;
        var metaInfo = db.findMetaInfo(fieldName);
        return metaInfo;
    }

    function onSelectSameLinkClick (ev) {
        /* user clicks the "select same" link in the meta bar */
        let parent = ev.target.parentElement;
        let metaIdx = parent.id.split("_")[1];
        let metaBarField = gMeta.rows[metaIdx];
        findCellsMatchingQueryList([{"m":metaBarField.field, "eq":metaBarField.value}], 
            function(cellIds) {
                colorByMetaField(metaBarField.field);
                renderer.selectSet(cellIds);
                renderer.drawDots();
                }
            );
    }

    function onMetaMouseOver (event) {
    /* called when user hovers over meta element: shows the histogram of selected cells */
        var metaHist = db.metaHist;

        // mouseover over spans or divs will not find the id, so look at their parent, which is the main DIV
        var target = event.target;

        var metaInfo = metaInfoFromElement(target);
        var fieldName = metaInfo.name;

        // change style of this field a little
        var metaSel = "#tpMetaBox_"+metaInfo.index;
        $(metaSel).addClass("tpMetaHover");
        $(metaSel+" .tpMetaValue").addClass("tpMetaHover");

        $(".tpSameLink").remove();

        if (gMeta.mode==="single" && metaInfo.type==="enum" && renderer.getSelection().length==1) {
            $("#tpMeta_"+metaInfo.index).append("<div title='select all cells with this value in this meta data field' class='tpSameLink' style='cursor: pointer; color:darkgrey; float:right'>Select same</div>");
            $('.tpSameLink').on("click", onSelectSameLinkClick);
        }

        if (metaHist===undefined || metaHist===null)
            return;

        var htmls = [];

        if (metaInfo.type==="uniqueString")
            htmls.push("<div>Cannot summarize: this is a field with unique values</div>");
        else
            htmls = buildMetaTip(metaInfo, metaHist[fieldName], htmls);

        $('#tpMetaTip').html(htmls.join(""));

        // make sure that tooltip doesn't go outside of screen
        //var tipTop = event.target.offsetTop;
        var tipTop = event.target.getBoundingClientRect().top-8;
        var tipHeight = $('#tpMetaTip').height();
        var screenHeight = $(window).height();
        if (tipTop+tipHeight > screenHeight)
            tipTop = screenHeight - tipHeight - 8;

        $('#tpMetaTip').css({top: tipTop+"px", left: metaBarWidth+"px", width:metaTipWidth+"px"});
        $('#tpMetaTip').show();
        activateTooltip(".tpSameLink");
    }

    function buildComboBox(htmls, id, entries, selIdx, placeholder, width, opts) {
    /* make html for a combo box and add lines to htmls list.
     * selIdx is an array of values if opt.multi exists, otherwise it's an int or 'undefined' if none. */

        let addStr = "";
        if (opts && opts.multi)
            addStr= " multiple";

        htmls.push('<select style=width:"'+width+'px" id="'+id+'"'+addStr+' data-placeholder="'+placeholder+'" class="tpCombo">');
        for (var i = 0; i < entries.length; i++) {
            var isSelStr = "";
            var entry = entries[i];

            // entries can be either key-val or just values
            var name, label;
            if (Array.isArray(entry)) {
                name = entry[0];
                label = entry[1];
            } else {
                name = label = entry;
            }

            // determine if element is selected
            let isSel = false;
            if (opts && opts.multi) {
                if (selIdx.indexOf(i)!==-1 || selIdx.indexOf(name)!==-1)
                    isSel = true;
            } else if ((selIdx!==undefined && i===selIdx))
                isSel = true;

            if (isSel)
                isSelStr = " selected";

            htmls.push('<option value="'+name+'"'+isSelStr+'>'+label+'</option>');
        }
        htmls.push('</select>');
    }

    function loadCoordSet(coordIdx, labelFieldName, targetRenderer, targetLabelField) {
        /* load coordinates and color by meta data */
        var rend = targetRenderer || renderer;
        var newRadius = db.conf.coords[coordIdx].radius;
        var colorOnMetaField = db.conf.coords[coordIdx].colorOnMeta;
        rend.background = null; // remove the background image
        rend.shareBackground = false; // split screen: the other panel no longer shows our layout

        // layouts can turn labels off, e.g. on a spatial slide where cluster labels pile up in the middle
        var labelsWereHidden = (rend.labelsHiddenByLayout===true);
        rend.labelsHiddenByLayout = !layoutShowsLabels(coordIdx);
        if (rend.labelsHiddenByLayout) {
            labelFieldName = null;
            if (targetRenderer)
                targetLabelField = null;
        }
        else if (labelsWereHidden && labelFieldName===null && !targetRenderer)
            labelFieldName = db.conf.labelField || null; // coming back from a layout without labels

        db.loadCoords(coordIdx,
                function(coords, info, clusterMids) {
                    gotCoords(coords, info, clusterMids, newRadius, rend);

                    if (targetRenderer)
                        setLabelField(targetLabelField, rend);
                    else
                        setLabelField(labelFieldName);

                    if (colorOnMetaField!==undefined) {
                        setColorByDropdown(colorOnMetaField);
                        colorByMetaField(colorOnMetaField, undefined);
                    }
                    else
                        rend.drawDots();
                },
                function(img) {
                    rend.setBackground(img);
                    if (rend.readyToDraw())
                        rend.drawDots();
                    else
                        console.log("got spatial, but cannot draw yet");
                },
                onProgress);
    }

    function changeLayout(coordIdx, doNotUpdateUrl, targetRenderer, targetLabelField) {
        /* activate a set of coordinates, given the index of a coordinate set */
        var labelFieldName = null;
        var labelFieldVal = $("#tpLabelCombo").val();
        if (labelFieldVal!==null) {
            var labelFieldToken = $("#tpLabelCombo").val().split("_")[1];
            if (labelFieldToken!=="none") {
                var labelFieldIdx = parseInt(labelFieldToken);
                labelFieldName = db.getMetaFields()[labelFieldIdx].name;
            }
        }

        loadCoordSet(coordIdx, labelFieldName, targetRenderer, targetLabelField);

        if (!targetRenderer)
            changeUrl({"layout":coordIdx, "zoom":null});
    }

    function changeLayoutByName(coordName, targetRenderer, targetLabelField) {
        /* activate a set of coordinates, given the shortLabel of a coordinate set */
        if (coordName===undefined)
            return;
       let coordIdx = db.findCoordIdx(coordName);
       if (coordIdx===undefined)
           alert("Coordinateset with name "+coordName+" does not exist");
        else
           changeLayout(coordIdx, undefined, targetRenderer, targetLabelField);
    }

    function configureRenderer(opts, targetRenderer) {
       /* given an obj with .coords, .meta or .gene, configure the current renderer */
       var targetLabelField = ('labelField' in opts) ? opts.labelField : undefined;
       if (opts.coords)
           changeLayoutByName(opts.coords, targetRenderer, targetLabelField);
       else if (targetLabelField !== undefined)
           setLabelField(targetLabelField, targetRenderer);
       if (opts.gene)
           colorByLocus(opts.gene);
       if (opts.meta)
           colorByMetaField(opts.meta);
    }

    function onLayoutChange(ev, params) {
        /* user changed the layout in the combobox */
        var coordIdx = parseInt(params.selected);
        changeLayout(coordIdx);

        // remove the focus from the combo box
        removeFocus();
    }

    function onGeneComboChange(ev) {
        /* user changed the gene in the combobox */
        var geneId = ev.target.value;
        if (geneId==="")
            return; // do nothing if user just deleted the current gene

        if (db.conf.atacSearch) {
            updatePeakListWithGene(geneId);
        } else {
            var geneInfo = db.getGeneInfo(geneId);
            if (db.heatmap)
                db.heatmap.highlightRow(geneInfo.sym || geneInfo.id);
            else
                colorByLocus(geneInfo.id);
        }
    }

    function onMetaComboChange(ev, choice) {
        /* called when user changes the meta field combo box */
        //if (choice.selected==="_none")
        var fieldId = parseInt(choice.selected.split("_")[1]);
        var fieldName = db.getMetaFields()[fieldId].name;

        if(DEBUG) {
            console.log(choice);
            console.log(ev);
        }

        colorByMetaField(fieldName);
    }

    function onLabelComboChange(ev, choice) {
        /* called when user changes the label field combo box */
        var fieldLabel = choice.selected.split("_")[1];
        if (fieldLabel==="none") {
            setLabelField(null); // = switch off labels
            changeUrl({"label":null});
        }
        else {
            var fieldIdx = parseInt(fieldLabel);
            var fieldName = db.getMetaFields()[fieldIdx].name;
            setLabelField(fieldName);
            changeUrl({"label":fieldName});
        }
        renderer.drawDots();
    }

    function showCollectionDialog(collName) {
        /* load collection with given name and open dialog box for it */
        loadCollectionInfo(collName, function(collData) { openDatasetDialog(collData)});
    }

    function onConfigLoaded(datasetName) {
        /* dataset config JSON is loaded -> build the entire user interface */
        cbTiming("config");
        // this is a collection if it does not have any field information
        if (db.conf.sampleDesc)
            gSampleDesc = db.conf.sampleDesc;
        else
            gSampleDesc = "cell";
        if (db.conf.featDesc)
            gFeatDesc = db.conf.featDesc;
        else
            if (db.isAtacMode())
                gFeatDesc = "ATAC peak";
            else
                gFeatDesc = "gene";


        // allow config to override the default palettes
        datasetGradPalette = cDefGradPalette;
        datasetQualPalette = cDefQualPalette;
        if (db.conf.defQuantPal)
            datasetGradPalette = db.conf.defQuantPal;
        if (db.conf.defCatPal)
            datasetQualPalette = db.conf.defCatPal;

        if (db.conf.metaBarWidth)
            metaBarWidth = db.conf.metaBarWidth;
        else
            metaBarWidth = 250;

        var hubUrl = makeHubUrl(null);
        $('#tpOpenGenome').attr("href", hubUrl);

        if (!db.conf.metaFields) {
            // pablo often has single-dataset installations, there is no need to open the
            // dataset selection box then.
            if (db.conf.datasets && db.conf.datasets.length===1 && datasetName==="") // "" is the root dataset
                loadDataset(db.conf.datasets[0].name, false);
            else
                showCollectionDialog(datasetName);
            return;
        }

        // Create renderer on first dataset load now that sampleCount is known.
        // Done here (after the collection early-return) so we never create the renderer
        // from a collection config that lacks a meaningful sampleCount.
        if (renderer === null) {
            var canvLeft = metaBarWidth + metaBarMargin;
            toolBarHeight = $('#tpToolBar').outerHeight(true) || toolBarHeight;
            var canvTop  = menuBarHeight + toolBarHeight;
            var canvWidth = window.innerWidth - canvLeft - legendBarWidth;
            var canvHeight = window.innerHeight - menuBarHeight - toolBarHeight;

            var rendDiv = document.createElement('div');
            rendDiv.id = "tpMaxPlot";

            // WebGL by default (maxPlot falls back to canvas 2D if WebGL2 does not work), URL drawMode=1 forces 2D
            const drawModeUrl = parseInt(getVar("drawMode"));
            const drawMode = Number.isInteger(drawModeUrl) ? drawModeUrl : undefined;
            renderer = new MaxPlot(rendDiv, canvTop, canvLeft, canvWidth, canvHeight, {lightMode: lightMode, drawMode: drawMode});
            window.renderer = renderer;
            if (renderer.webglFailReason)
                reportWebglProblem("webgl_unavailable", renderer.webglFailReason);
            renderer.onWebglEvent = function(eventName) { reportWebglProblem(eventName); };
            if (DEBUG) wrapDrawTiming(renderer); // time each WebGL draw in the debug bar

            document.body.appendChild(rendDiv);
            activateTooltip(".mpButton");
            renderer.activateSliders();

            var cellCountDiv = document.createElement('span');
            cellCountDiv.id = "tpCellCount";
            renderer.statusLine.appendChild(cellCountDiv);

            self.tooltipDiv = makeTooltipCont();
            document.body.appendChild(self.tooltipDiv);

            // The legend is a full-height right-hand column, so its top is
            // menuBarHeight -- the same as #tpLeftSidebar, which it mirrors.
            // Not canvTop: the canvas starts below the toolbar, the side columns
            // do not. Passing toolBarHeight here overlapped the grey menu bar.
            buildEmptyLegendBar(metaBarWidth + metaBarMargin + renderer.width,
                                menuBarHeight);

            // Set buttons/inputs to not inherit color from bootstrap by default
            let bootstrapSheetRules = [...[...document.styleSheets].find((sheet) => sheet.href && sheet.href.includes("bootstrap.min.css")).cssRules];
            let interactableRule = bootstrapSheetRules.find((rule) => rule.selectorText == 'button, input, optgroup, select, textarea');
            interactableRule.style.color = "revert";

            updateLightModeHTML(lightMode);

            renderer.setupMouse();
            $(window).resize(onWindowResize);

            renderer.onLabelClick = onClusterNameClick;
            renderer.onLabelHover = onClusterNameHover;
            renderer.onNoLabelHover = onNoClusterNameHover;
            renderer.onCellClick = onCellClickOrHover;
            renderer.onCellHover = onCellClickOrHover;
            renderer.onNoCellHover = clearMetaAndGene;
            renderer.onLineHover = onLineHover;
            renderer.onZoom100Click = onZoom100Click;
            renderer.onSelChange = onSelChange;
            renderer.onRadiusAlphaChange = onRadiusAlphaChange;
            renderer.onSliderChange = onSliderChange;

            renderer.canvas.addEventListener("mouseleave", hideTooltip);
        }

        renderer.setPos(null, metaBarWidth+metaBarMargin);

        loadCustomFieldsFromStorage();

        // annotation sync (account system) — only when login is enabled in
        // cb.conf. A share link in the URL wins; otherwise pull the user's own
        // copy. syncCustomFieldsFromServer() is itself a no-op when logged out.
        if (cbLoginEnabled()) {
            var annotShareToken = getVar("annotShare");
            if (annotShareToken)
                loadSharedAnnotations(annotShareToken, function(err) { if (err) alert(err); });

            var deShareToken = getVar("deShare");
            if (deShareToken)
                deOpenShared(deShareToken);
            else
                syncCustomFieldsFromServer();
        }
        // a comparison that was still running when this page was last closed
        if (cbDeEnabled() && !getVar("deShare"))
            deResumePending();

        cartLoad(db);
        if (getVar("exprGene")) {
            // show the gene expression viewer
            buildExprViewWindow()
        }
        else {
            // show the UMAP view
            let showTutorial = true;

            loadAndRenderData();
            resizeDivs(true);
            // special URL argument allows to force the info dialog to open
            if (getVar("openDialog")) {
                openDatasetDialog(db.conf, db.name); // open Info dialog
                showTutorial = false;
            }
            cartSave(db); // = set the current URL from local storage settings

            // start the tutorial after a while
            var introShownBefore = localStorage.getItem("introShown");
            if (introShownBefore===undefined || introShownBefore===null)
               setTimeout(function(){ showIntro(true); }, 3000); // shown after 5 secs
        }

    }

    function loadDataset(datasetName, resetVars, md5) {
        /* load a dataset and optionally reset all the URL variables.
         * When a dataset is opened through the UI, the variables have to
         * be reset, as their values (gene or meta data) may not exist
         * there. If it's opened via a URL, the variables must stay. */

        cbTimingReset();
        cbTiming("dataset "+datasetName);

        gRecentGenes = [];
        // collections are not real datasets, so ask user which one they want

        // tear down any differential-expression state/overlays: the group
        // selection, results, and the gene badge belong to the old dataset and
        // must not carry over (stale chips with no cells, a leftover gene badge).
        deOnDatasetChange();

        if (db!==null && db.heatmap)
            removeHeatmap();
        removeSplit(renderer);

        db = new CbDbFile(datasetName);
        cellbrowser.db = db; // easier debugging

        var vars;
        if (resetVars)
            vars = {};

        if (datasetName!=="")
            changeUrl({"ds":datasetName.replace(/\//g, " ")}, vars); // + is easier to type than %23

        db.loadConfig(onConfigLoaded, md5);
        trackEvent("open_dataset", datasetName);
        trackEventObj("select_content", {content_type: "dataset", item_id: datasetName});
    }

    function loadCollectionInfo(collName, onDone) {
        /* load collection info and run onDone */
        var jsonUrl = cbUtil.dataUrl([collName, "dataset.json"]);
        cbUtil.loadJson(jsonUrl, onDone);
    }

    function onDatasetChange(ev, params) {
        /* user changed the dataset in the collection dropdown box */
        /* jshint validthis: true */
        $(this).blur();
        removeFocus();

        var parts = params.selected.split("?");
        var datasetName = parts[0];
        var md5 = parts[1];
        loadDataset(datasetName, true, md5);
    }

    function buildLayoutCombo(coordLabel, htmls, files, id, left, top) {
        /* files is a list of elements with a shortLabel attribute. Build combobox for them. */
        if (!files || files.length === 0) return;
        if (!coordLabel)
            coordLabel = "Embedding";

        //htmls.push('<div class="tpToolBarItem" style="position:absolute;left:'+left+'px;top:'+top+'px"><label for="'+id+'">');
        htmls.push('<div class="tpLeftSideItem"><label for="'+id+'">');
        htmls.push(coordLabel);
        htmls.push("</label>");

        var entries = [];
        for (var i = 0; i < files.length; i++) {
            var coordFiles = files[i];
            var label = coordFiles.shortLabel;
            if (label===undefined)
                warn("Layout coordinate file "+i+" has no .shortLabel attribute");
            entries.push([i, label]);
        }
        buildComboBox(htmls, id, entries, 0, "Select a layout algorithm...", "100%");
        htmls.push('</div>');

        htmls.push('<form id="radiusAlphaForm">');
        htmls.push('<div class="tpLeftSideItem">');
        htmls.push('<label for="tpSizeInput">Circle size factor (1-7)</label>');
        htmls.push('&nbsp;<input id="tpSizeInput" type="text" size="6"></input>');
        htmls.push('</div>'); // tpLeftSideItem

        htmls.push('<div class="tpLeftSideItem">');
        htmls.push('<label for="tpAlphaInput">Transparency factor (1-7)</label>');
        htmls.push('&nbsp;<input id="tpAlphaInput" type="text" size="6"></input>');
        htmls.push('</div>'); // tpLeftSideItem

        htmls.push('<input type="submit" value="Apply" style="float: right; margin-right:4px" id="tpSetRadiusAlphaButton"></input><br>');
        htmls.push('<small>You can also change size and transparency with the sliders at the bottom right of the image</small>');
        htmls.push('</form>');
    }

    function buildCollectionCombo(htmls, id, width, left, top) {
        /* build combobox with shortLabels of all datasets that are part of same collection */
        //htmls.push('<div class="tpToolBarItem" style="position:absolute;width:'+width+'px;left:'+left+'px;top:'+top+'px"><label for="'+id+'">Jump to...</label>');
        htmls.push('<div class="tpToolBarItem" style="position:relative;margin-left:10px;width:'+width+'px;top:'+top+'px"><label for="'+id+'">Jump to...</label>');

        var entries = [];
        //var linkedDatasets = parentConf.datasets;
        //for (var i = 0; i < linkedDatasets.length; i++) {
            //var dsInfo = linkedDatasets[i];
            //entries.push( [i, dsInfo.shortLabel] );
        //}

        buildComboBox(htmls, id, entries, 0, "Select a dataset...", width);
        htmls.push('</div>');
    }

    function buildMetaFieldCombo(htmls, idOuter, id, left, selectedField, optStr) {
        /* build htmls to select a meta data field from */
        var metaFieldInfo = db.getMetaFields();
        htmls.push('<div id="'+idOuter+'" style="padding-left:2px; display:inline">');
        //var entries = [["_none", ""]];
        var entries = [];
        var selIdx = 0;

        // special handling for the 'Label by Annotation' dropdown
        var doLabels = (optStr==="doLabels");
        if (doLabels)
            entries.push( ["tpMetaVal_none", "No label"] );

        for (var i = 1; i < metaFieldInfo.length; i++) { // starts at 1, skip ID field
            var field = metaFieldInfo[i];
            var fieldName = field.label;
            var isNumeric = (field.type==="int" || field.type==="float");
            var hasTooManyVals = (field.diffValCount>MAXCOLORCOUNT);
            if ((optStr==="noNums" && isNumeric) || 
                (optStr=='doLabels' && (isNumeric || hasTooManyVals))) {
                    continue;
            }

            entries.push( ["tpMetaVal_"+i, fieldName] );
            if (selectedField == fieldName) {
                selIdx = i-1; // -1 because the first element was skipped
            }
        }

        buildComboBox(htmls, id, entries, selIdx, "select a field...", 50);
        htmls.push('</div>');
    }

    function getGeneLabel() {
        /* some datasets have data not on genes, but on other things e.g. "lipids". The config can
         * define a label for the rows in the expression matrix */
        var geneLabel = "Gene";
        if (db.conf.atacSearch)
            geneLabel = "peak";
        if (db.conf.geneLabel)
            geneLabel = db.conf.geneLabel;
        return geneLabel;
    }

    function getGeneLabelPlural() {
        /* plural form of getGeneLabel(); can be overridden with geneLabelPlural in the config */
        if (db.conf.geneLabelPlural)
            return db.conf.geneLabelPlural;
        return getGeneLabel()+"s";
    }

    function splitButtonLabel(state) {
        let dataType = getGeneLabel();
        if (state)
            return "Split on this "+dataType[0].toLowerCase() + dataType.slice(1);
        else
            return "Remove split screen";
    }

    function buildGeneCombo(htmls, id, left, width) {
        /* Combobox that allows searching for genes */
        var isHeatmap = db.conf.display === "heatmap";
        htmls.push('<div class="tpLeftSideItem" style="padding-left: 3px">');
        var title = isHeatmap ? "Search "+getGeneLabel() : "Color by "+getGeneLabel();
        if (db.conf.atacSearch)
            title = "Find "+gFeatDesc+" at or close to:"
        htmls.push('<label style="display:block; margin-bottom:8px; padding-top: 8px;" for="'+id+'">'+title+'</label>');
        var geneLabel = getGeneLabel().toLowerCase();
        var boxLabel = 'search for '+geneLabel+'...';
        if (db.conf.atacSearch)
            boxLabel = "enter gene or chrom:start-end";
        htmls.push('<select style="width:'+width+'px" id="'+id+'" placeholder="'+boxLabel+'" class="tpCombo">');
        htmls.push('</select>');

        if (!isHeatmap) {
            htmls.push('<div><button style="margin-top:4px" id="tpSplitOnGene">'+splitButtonLabel(true)+'</button>');
            htmls.push('<button style="margin-left: 4px" id="tpMultiGene">Multi Gene</button></div>');
            htmls.push('<div><button style="margin-top:4px" id="tpResetColors">Reset to default coloring</button></div>');
        }
        htmls.push('</div>');
    }


    function activateCombobox(id, widthPx) {
        var opts = {inherit_select_classes: true, disable_search_threshold: 10};
        if (widthPx != null) opts.width = widthPx;
        $('#'+id).chosen(opts);
    }

    function measureLongestOptionPx(id) {
        /* Measure the pixel width needed to show the longest option text without wrapping. */
        var sel = document.getElementById(id);
        if (!sel) return 120;
        var probe = document.createElement('span');
        probe.style.cssText = 'position:absolute;left:-9999px;top:-9999px;visibility:hidden;font-size:14px;white-space:nowrap;padding:0 32px 0 8px';
        document.body.appendChild(probe);
        var maxW = 120;
        for (var i = 0; i < sel.options.length; i++) {
            probe.textContent = sel.options[i].text;
            if (probe.offsetWidth > maxW) maxW = probe.offsetWidth;
        }
        document.body.removeChild(probe);
        return maxW;
    }

    function activateComboboxFixedWidth(id) {
        /* Activate chosen and permanently lock container to the longest option width.
           Uses a !important CSS rule so no subsequent chosen:updated or flex reflow can override it. */
        var w = measureLongestOptionPx(id);
        activateCombobox(id, w);
        var rule = '#' + id + '_chosen { width: ' + w + 'px !important; min-width: ' + w + 'px !important; }';
        var styleEl = document.createElement('style');
        styleEl.textContent = rule;
        document.head.appendChild(styleEl);
    }

    function updateCollectionCombo(id, collData) {
        /* load dataset sibling labels into collection combobox from json */
        var htmls = [];
        var datasets = collData.datasets;
        // A collection that has been reduced to a single visible dataset has
        // nowhere to jump to, so the dropdown is just a confusing no-op. Hide it
        // rather than offering a one-item menu whose only entry is the current
        // dataset. The combo is still built, so it repopulates if siblings
        // are ever unhidden.
        if (!datasets || datasets.length <= 1) {
            $('#'+id).closest('.tpToolBarItem').hide();
            return;
        }
        for (var i = 0; i < datasets.length; i++) {
            var ds = datasets[i];
            var selStr =  "";
            if (ds.name===db.conf.name)
                selStr = "selected";
            var val = ds["name"]+"?"+ds["md5"];
            htmls.push('<option value="'+val+'"'+selStr+'>'+ds.shortLabel+'</option>');
        }
        $('#'+id).html(htmls.join(""));
        $("#"+id).trigger("chosen:updated");
    }

    function updateCollectionComboNested(id, gpConf, currentDsName) {
        /* For datasets 3+ levels deep: build an optgroup dropdown showing all
           subcollections under the grandparent, each with their leaf datasets.
           Fires parallel requests (one per subcollection). */
        var subColls = gpConf.datasets;
        var total = subColls.length;
        var loaded = 0;
        var collData = {};

        function tryRender() {
            loaded++;
            if (loaded < total) return;

            var htmls = [];
            for (var i = 0; i < subColls.length; i++) {
                var sc = subColls[i];
                var leaves = collData[sc.name];
                if (!leaves || leaves.length === 0) continue;

                htmls.push("<optgroup label='" + sc.shortLabel + "'>");
                for (var j = 0; j < leaves.length; j++) {
                    var ds = leaves[j];
                    var selStr = (ds.name === currentDsName) ? " selected" : "";
                    var val = ds.name + "?" + ds.md5;
                    htmls.push("<option value='" + val + "'" + selStr + ">"
                        + ds.shortLabel + "</option>");
                }
                htmls.push("</optgroup>");
            }
            $('#' + id).html(htmls.join(""));
            $("#" + id).trigger("chosen:updated");
        }

        for (var i = 0; i < subColls.length; i++) {
            (function(sc) {
                if (sc.isCollection) {
                    loadCollectionInfo(sc.name, function(conf) {
                        collData[sc.name] = conf.datasets || [];
                        tryRender();
                    });
                } else {
                    collData[sc.name] = [sc];
                    tryRender();
                }
            })(subColls[i]);
        }
    }

    /* ----- PEAK LIST START ----- */

    function buildPeakList(htmls) {
        /* add a container for the list of peaks to htmls */
        htmls.push("<div id='tpPeakListTitle'>"+gFeatDesc+" found</div>");

        htmls.push("<div id='tpPeakList' style='height: 30%'>");
            htmls.push("<span id='noPeaks'>No genes or ranges found</span>");
        htmls.push("</div>");

        htmls.push("<div id='tpPeakListSelector'>");
        //htmls.push("<input id='tpPeakListAuto' style='margin-right: 3px' type='checkbox' checked>");
        htmls.push("<div id='tpPeakListButtonControls' style='margin-left: 4px'>");
        htmls.push('<button title="Select all peaks in the list above" id="tpPeakListAll">All</button>');
        htmls.push('<button title="Select no peaks in the list above" id="tpPeakListNone">None</button>');
        htmls.push('<button title="Select only peaks within a certain distance upstream from the TSS. Click on the field to edit the distance. Click the button to select the peaks." id="tpPeakListUpstream">');
        htmls.push('<input id="tpPeakListAutoDist" type="text" value="2" style="width:2em;border: 0;height: 0.8em;">');
        htmls.push('kbp upstream</button>');
        htmls.push("<div id='tpPeakListButtons'>");

        //htmls.push("<label for='tpPeakListAuto' style='display:inline; font-weight:normal'>Peaks ");
            //htmls.push("<input id='tpPeakListAutoDist' style='width:2em; height:1.3em; margin-right: 0.3em' type='text' value='2'>");
            //htmls.push("kbp upstream</input>");
            //htmls.push("<button id='tpPeakListUpstream' style='float:right; margin-top: 2px'>Select</button>");
        //htmls.push("</label>");
        htmls.push("</div>"); // tpPeakListButtons
        htmls.push("</div>"); // tpPeakListBottons
        htmls.push("</div>"); // tpPeakListSelector
    }

    function peakListShowTitle(sym, chrom, start, end) {
        /* update the peak list box title */
        var el = getById("tpPeakListTitle");
        if (sym)
            el.innerHTML = "<b>"+sym+"</b>, TSS at <span id='tpTss'>"+chrom+":"+start+"</span>";
        else
            el.innerHTML = "Peaks at <b>"+chrom+":"+prettySeqDist(start)+"-"+prettySeqDist(end)+"</b>";
    }

    function peakListSetStatus(str) {
        /* given a string like "chr1|1000|2000+chr2|3000|4000" set the corresponding checkboxes */
        if (!db.conf.atacSearch)
            return;
        let activePeaks = str.split("+");
        let inEls = document.querySelectorAll(".tpPeak > input");
        for (let el of inEls) {
            let parts = el.id.split(":");
            let peakId = parts[1]+"|"+parts[2]+"|"+parts[3];
            el.checked = (activePeaks.includes(peakId));
        }
    }

    function peakListGetPeaksWith(status) {
        /* return array of objects , e.g. [ {chrom:"chr1", start:1000, end:2000, dist:-70000, el:<domObject>} ]
         * status can be "on" or "off" = will only return ranges that are checked or unchecked.
         * */
        let ranges = [];
        let inEls = document.querySelectorAll(".tpPeak > input");
        for (let el of inEls) {
            if (status==="on" && !el.checked)
                continue;
            else if (status==="off" && el.checked)
                continue;
            let parts = el.id.split(":");
            ranges.push({
                "chrom" : parts[1],
                start : parseInt(parts[2]),
                end : parseInt(parts[3]),
                dist : parseInt(parts[4]),
                el : el,
                locusName : parts[1]+"|"+parts[2]+"|"+parts[3]
            });
        }
        return ranges;
    }

    function peakListSerialize() {
        /* return a summary of all currently selected peaks, e.g. "chr1|1000|2000+chr2|3000|4000" */
        let ranges = [];
        for (let r of peakListGetPeaksWith("on")) {
            let locusId = r.chrom+"|"+r.start+"|"+r.end;
            ranges.push(locusId);
        }
        return ranges.join("+");
    }

    function onPeakChange(ev) {
        /* user checks or unchecks a peak */
        //let el = ev.currentTarget.firstChild; // user may have clicked the label
        //var isChecked = el.checked;
        //var peakInfos = el.id.split(":");
        //let chrom = peakInfos[1];
        //let start = peakInfos[2];
        //let end = peakInfos[3];
        //let prefix = "+";
        //if (!isChecked)
            //prefix = "-";
        //let rangeStr = prefix+chrom+"|"+start+"|"+end;
        let rangeStr = peakListSerialize();
        if (rangeStr==="")
            colorByNothing();
        else
            colorByLocus(rangeStr);
    }

    function peakListShowRanges(chrom, foundRanges, searchStart) {
        /* load a list of ranges (arrays of [start, end] into the peak list box */
        var htmls = [];
        var i = 0;
        if (foundRanges.length === 0) {
            htmls.push("No peaks around this gene");
        }
        else
            for (let rangeInfo of foundRanges) {
                let foundStart = rangeInfo[0];
                let foundEnd = rangeInfo[1];
                //let label = chrom+":"+foundStart+"-"+foundEnd;
                let dist = foundStart-searchStart;
                let label = prettySeqDist(dist, true);
                let regLen = foundEnd-foundStart;
                if (regLen!==0)
                    label += ", "+(foundEnd-foundStart)+" bp long";
                let checkBoxId = "range:"+chrom+":"+foundStart+":"+foundEnd+":"+dist;
                htmls.push("<div class='tpPeak'>");
                htmls.push("<input class='tpPeakCheckbox' style='margin-right: 4px' id='"+checkBoxId+"' type='checkbox'>");
                htmls.push("<label for='"+checkBoxId+"'>"+label+"</label>");
                htmls.push("</div>");
                i++;
            }
        var divEl = document.getElementById("tpPeakList");
        divEl.innerHTML = htmls.join(""); // set the DIV
        classAddListener("tpPeak", "input", onPeakChange);
    }

    function onPeakAll(ev) {
        /* select all peaks */
        let peaks = peakListGetPeaksWith("off");
        let peakNames = [];
        if (peaks.length>100) {
            alert("More than 100 peaks to select. This will take too long. Please contact us if you need this feature.");
            return;
        }
        for (let p of peaks) {
            peakNames.push(p.locusName);
            p.el.checked = true;
        }
        if (peakNames.length===0)
            return;

        let locusStr = "+"+peakNames.join("+");
        colorByLocus(locusStr);
    }

    function onPeakNone(ev) {
        /* unselect all peaks */
        let peaks = peakListGetPeaksWith("on");
        let peakNames = [];
        for (let p of peaks) {
            peakNames.push(p.locusName);
            p.el.checked = false;
        }

        colorByNothing();
        changeUrl({"locus":null, "meta":null});
        renderer.drawDots();
    }

    function onPeakUpstream(ev) {
        /* select all peaks that are closer than the distance in #tpPeakListAutoDist */
        if (ev.target.id==="tpPeakListAutoDist")
            // user actually clicked the input box = do nothing
            return;
        let maxDistStr = document.getElementById("tpPeakListAutoDist").value;
        let maxDist = parseInt(maxDistStr);
        if (isNaN(maxDist)) {
            alert(maxDistStr+" is not a number");
            return;
        }
        if (maxDist > 2000) {
            alert("The distance filter is too high: "+maxDistStr+". It cannot be larger than 2000, = 2Mbp. If you think this is too restrictive, please contact us.");
            return;
        }
        maxDist = -1*maxDist*1000; // needs to be negative

        let addPeaks = [];
        let peaks = peakListGetPeaksWith("off");
        for (let p of peaks) {
            let dist = p.dist;
            if (dist < 0 && dist > maxDist) {
                addPeaks.push(p.chrom+"|"+p.start+"|"+p.end);
                p.el.checked = true;
            }
        }

        if (addPeaks.length===0) {
            alert("Either there is no active gene TSS or there are no peaks at "+maxDist+" bp relative to the TSS");
            return;
        }

        let loadStr = addPeaks.join("+")

        colorByLocus(loadStr);
        ev.stopPropagation();
    }

    /* ----- PEAK LIST END ----- */

    function selectizeSendGenes(arr, callback) {
        /* given an array of strings s, return an array of objects with id=s and call callback with it.*/
        let foundArr = [];
        for (let o of arr) {
            var text = o.sym;
            if (o.sym!==o.id)
                text = o.sym + " (" + o.id+")";
            foundArr.push( {"id": o.id, "text": text} );
        }
        callback(foundArr);
    }

    function comboLoadGene(query, callback) {
        /* The load() function for selectize for genes.
         * called when the user types something into the gene box, returns matching gene symbols */
        if (!query.length)
            return callback();
        this.clearOptions();
        var genes = db.findGenes(query);
        selectizeSendGenes(genes, callback);
    }

    function updatePeakListWithGene(geneId) {
        /* update the peak list box with all peaks close to a gene's TSS */
        var peaksInView = db.findRangesByGene(geneId);
        var gene = db.getGeneInfoAtac(geneId);
        peakListShowTitle(gene.sym, gene.chrom, gene.chromStart);
        peakListShowRanges(gene.chrom, peaksInView.ranges, gene.chromStart);
        changeUrl({"locusGene":geneId});
    }

    function updatePeakListCheckboxes(rangeStr) {
        /* check all the boxes of peaks for rangeStr, which has format chr7|115585018|115585471+chr7|115596153|115596958 */

        let checkRanges = rangeStr.split("+");
        for (let el of document.getElementsByClassName("tpPeakCheckbox")) {
            // id is something like "range:chr7:115193275:115194105:-404621"
            let idStr = el.id;
            let parts = idStr.split(":");
            let chrom = parts[1];
            let start = parts[2];
            let end = parts[3];
            let range = chrom+"|"+start+"|"+end;
            if(DEBUG) console.log(range, checkRanges);
            if (checkRanges.includes(range)) {
                el.checked=true;
            }
        }
    }

    function comboLoadAtac(query, callback) {
        /* The load() function for selectize for ATAC datasets.
         * called when the user types something into the gene box, calls callback with matching gene symbols or peaks
         * or shows the peaks in the peakList box */
        if (!query.length)
            return callback();

        this.clearOptions();
        this.renderCache = {};

        var range = cbUtil.parseRange(query);
        if (range===null) {
            if (!db.geneToTss || db.geneToTss===undefined)
                db.indexGenesAtac();

            var geneInfos = db.findGenesAtac(query);

            if (geneInfos.length === 0)
                return;

            if (geneInfos.length > 1)
                selectizeSendGenes(geneInfos, callback);
            else {
                var geneId = geneInfos[0].id;
                updatePeakListWithGene(geneId);
            }
        } else {
            // user entered a range e.g. chr1:0-190k or chr1:1m-2m
            let searchStart = range.start;
            let searchEnd = range.end;
            peakListShowTitle(null, range.chrom, range.start, range.end);
            let foundRanges = db.findOffsetsWithinPos(range.chrom, searchStart, searchEnd);
            peakListShowRanges(range.chrom, foundRanges, searchStart);
        }
    }

    function comboRender(item, escape) {
        if (item.dist)
            return '<div style="display:block">'+escape(item.text)+'<div style="text-color: darkgrey; font-size:80%;float:right">+'+prettyNumber(item.dist, "bp")+'</div>';
        else
            return '<div>'+escape(item.text)+'</div>';
    }

    function arrayBufferToString(buf, callback) {
        /* https://stackoverflow.com/questions/8936984/uint8array-to-string-in-javascript */
         var bb = new Blob([new Uint8Array(buf)]);
         var f = new FileReader();
         f.onload = function(e) {
           callback(e.target.result);
         };
         f.readAsText(bb);
    }


    function makeXenaUrl(metaFieldName, geneSyms, geneSym, actMeta) {
        /* return URL to Xena view with this dataset and geneSyms loaded */
        var xenaId = db.conf.xenaId;
        var phenoId = db.conf.xenaPhenoId;
        var browser = 'https://singlecell.xenabrowser.net/';
        var view = [{
                name: phenoId,
                host: 'https://singlecellnew.xenahubs.net',
                fields: metaFieldName,
                columnLabel : 'Cell Annotations',
                fieldLabel: metaFieldName
            }];

        if (geneSyms.length!==0)
            view.push({
                name: xenaId,
                host: 'https://singlecellnew.xenahubs.net',
                fields: geneSyms.join(" "),
                width : 15*geneSyms.length,
                columnLabel : 'Dataset genes',
                fieldLabel: geneSyms.join(" ")
            });

        if (actMeta)
            view.push({
                name: phenoId,
                host: 'https://singlecellnew.xenahubs.net',
                fields: actMeta,
                width : 120,
                columnLabel : 'Current Meta',
                fieldLabel: actMeta
            });

        if (geneSym)
            view.push({
                name: xenaId,
                host: 'https://singlecellnew.xenahubs.net',
                fields: geneSym,
                width : 120,
                columnLabel : 'Current Gene',
                fieldLabel: geneSym
            });

        var heatmap = { "showWelcome" : false };

        var url = browser + 'heatmap/?columns=' +
            encodeURIComponent(JSON.stringify(view)) +
            '&heatmap=' + encodeURIComponent(JSON.stringify(heatmap));
        return url;
    }

    function makeHubUrl(geneSym, hubConf) {
        /* return URL of the hub.txt file, possibly jumping to a given gene. hubConf is an object with
         * hubUrl, ucscDb and name (the dataset name), the default is the currently loaded dataset. */
            if (!hubConf)
                hubConf = loadedHubConf();
            var hubUrl = hubConf.hubUrl;

            if (hubUrl===undefined)
                return null;

            // we accept full session links in the hubUrl statement and just pass these through
            if (hubUrl && hubUrl.indexOf("genome.ucsc.edu/s/")!==-1)
                return hubUrl;

            var ucscDb = hubConf.ucscDb;
            if (ucscDb===undefined) {
                alert("Internal error: ucscDb is not defined in cellbrowser.conf. Example values: hg19, hg38, mm10, etc. You have to set this variable to make track hubs work.");
                return "";
            }

            var fullUrl = null;
            if (hubUrl.indexOf("/")===-1) {
                // no slash -> it's not a URL at all but just a track name (e.g. "tabulamuris")
                var trackName = hubUrl;
                fullUrl = "https://genome.ucsc.edu/cgi-bin/hgTracks?"+trackName+"=full&genome="+ucscDb;
            } else {
                // it's a url to a hub.txt file: either relative or absolute
                if (!hubUrl.startsWith("http")) {
                    // relative URL to a hub.txt file -> make absolute now.
                    // hgTracks fetches this itself, so it has to be fully
                    // qualified, and it has to point at the data tree (which
                    // cb.conf dataRoot may put on another host) rather than at
                    // whatever directory served this page.
                    hubUrl = cbUtil.absDataUrl([hubConf.name, hubUrl]);
                }
                // URL is an absolute link to a hub.txt URL
                fullUrl = "https://genome.ucsc.edu/cgi-bin/hgTracks?hubUrl="+hubUrl+"&genome="+ucscDb;
            }

            if (geneSym && !geneSym.startsWith("atac-")) {
                // ATAC peaks are "chr8|71497881|71498280", several joined with "+". The Genome Browser
                // can't search for these, so show one range around all peaks on the first peak's chromosome.
                var peaks = geneSym.split("+").map(function(p) { return p.split("|"); });
                var isPeaks = peaks.every(function(p) { return p.length===3 && /^\d+$/.test(p[1]) && /^\d+$/.test(p[2]); });
                if (isPeaks) {
                    var chrom = peaks[0][0];
                    var onChrom = peaks.filter(function(p) { return p[0]===chrom; });
                    var start = Math.min.apply(null, onChrom.map(function(p) { return parseInt(p[1]); }));
                    var end = Math.max.apply(null, onChrom.map(function(p) { return parseInt(p[2]); }));
                    fullUrl += "&position="+chrom+":"+(start+1)+"-"+end; // peaks are 0-based, positions 1-based
                } else
                    fullUrl += "&position="+geneSym+"&singleSearch=knownCanonical";
            }

            return fullUrl;
    }

    function onGenomeButtonClick(ev) {
        /* run when the user clicks the 'genome browser' button */
        let actSym = null;
        if (gLegend.type==="expr")
            actSym = gLegend.geneSym;

        var fullUrl = makeHubUrl(actSym);
        db.gbWin = window.open(fullUrl, 'gbTab');
        return false;
    }

    // ---- track hub links: UCSC Genome Browser and IGV Desktop ----

    function loadedHubConf() {
        /* return hubUrl, ucscDb and dataset name of the currently loaded dataset */
        return {hubUrl:db.conf.hubUrl, ucscDb:db.conf.ucscDb, name:db.name};
    }

    function hubTxtUrl(hubConf) {
        /* return the absolute URL of the hub.txt file, or null if hubUrl is not a hub.txt URL
         * but a track name or a UCSC session link */
        var hubUrl = hubConf.hubUrl;
        if (!hubUrl || hubUrl.indexOf("/")===-1 || hubUrl.indexOf("genome.ucsc.edu/s/")!==-1)
            return null;
        if (hubUrl.startsWith("http"))
            return hubUrl;
        return cbUtil.absDataUrl([hubConf.name, hubUrl]);
    }

    function igvLinkAttrs(hubConf) {
        /* return the data- attributes that the IGV click handler needs */
        return "data-hub='"+encodeURIComponent(hubTxtUrl(hubConf))+"' data-db='"+encodeURIComponent(hubConf.ucscDb)+"'";
    }

    function htmlAddHubLinks(htmls, desc, dsName) {
        /* add links to the dataset's track hub on the UCSC Genome Browser and IGV Desktop to the dataset
         * info pane. hubUrl and ucscDb come from the dataset's desc.json, copied there by cbBuild from
         * cellbrowser.conf */
        var hubConf = {hubUrl:desc.hubUrl, ucscDb:desc.ucscDb, name:dsName};
        if (!hubConf.hubUrl && db && db.name===dsName && db.conf.hubUrl) // desc.json from an older cbBuild
            hubConf = loadedHubConf();
        if (!hubConf.hubUrl || !hubConf.ucscDb)
            return;

        htmls.push("<b>Genome browser tracks: </b>");
        htmls.push("<a target=_blank href='"+makeHubUrl(null, hubConf)+"'>Open on UCSC Genome Browser</a>");
        if (hubTxtUrl(hubConf)!==null) {
            htmls.push(" | <a href='#' class='tpIgvLink' "+igvLinkAttrs(hubConf)+
                " title='Load the bigWig/bigBed files of this dataset into IGV Desktop on your computer'>Open in IGV</a>");
            htmls.push(" <span class='tpIgvNote' style='color:#666'>(IGV Desktop must be running)</span>");
        }
        htmls.push("<br>");
    }

    // track types in a trackDb that IGV Desktop can load from a URL
    var cIgvTypes = ["bigWig", "bigBed", "bigNarrowPeak", "bigGenePred", "bigPsl", "bigBarChart", "bigLolly",
        "bam", "vcfTabix"];

    function parseRaStanzas(text) {
        /* parse a UCSC .ra file (hub.txt, genomes.txt, trackDb.txt) into a list of objects, one per stanza */
        var stanzas = [];
        var cur = null;
        var lines = text.split(/\r?\n/);
        for (var i=0; i<lines.length; i++) {
            var line = lines[i].trim();
            // a line can be continued with a backslash at the end
            while (line.endsWith("\\") && i+1<lines.length) {
                line = line.slice(0,-1) + " " + lines[++i].trim();
            }
            if (line==="") {
                cur = null;
                continue;
            }
            if (line.startsWith("#"))
                continue;
            var spcPos = line.search(/\s/);
            var key = (spcPos===-1 ? line : line.slice(0, spcPos));
            var val = (spcPos===-1 ? "" : line.slice(spcPos).trim());
            if (cur===null) {
                cur = {};
                stanzas.push(cur);
            }
            cur[key] = val;
        }
        return stanzas;
    }

    async function fetchText(url) {
        /* return the text of a URL, throw an Error on HTTP errors */
        var resp = await fetch(url);
        if (!resp.ok)
            throw new Error("Could not load "+url+" (HTTP status "+resp.status+")");
        return await resp.text();
    }

    async function trackDbIgvTracks(url, baseUrl, tracks, depth) {
        /* parse a trackDb file, follow its 'include' lines, append the IGV-loadable tracks to tracks.
         * The include lines are found in the raw text, they can be anywhere in the file. An include path is
         * relative to the file with the include line, but like on the UCSC Genome Browser, a bigDataUrl is
         * always relative to the top trackDb file (or hub.txt), baseUrl. */
        if (depth > 5)
            return;
        var text = await fetchText(url);
        var includes = text.match(/^\s*include\s+\S+/gm) || [];
        addIgvTracks(parseRaStanzas(text), baseUrl, tracks);
        for (var inc of includes)
            await trackDbIgvTracks(new URL(inc.trim().split(/\s+/)[1], url).href, baseUrl, tracks, depth+1);
    }

    function addIgvTracks(stanzas, baseUrl, tracks) {
        /* append {url, name} for all stanzas with a bigDataUrl of a type IGV can load to tracks.
         * Subtracks that are off by default ('parent x off') are skipped, like on the UCSC Genome Browser */
        for (var st of stanzas) {
            if (!st.track || !st.bigDataUrl || !st.type)
                continue;
            var type = st.type.split(/\s+/)[0];
            if (cIgvTypes.indexOf(type)===-1)
                continue;
            if (st.parent && st.parent.split(/\s+/)[1]==="off")
                continue;
            var name = (st.shortLabel || st.track).replace(/,/g, " ");
            tracks.push({url:new URL(st.bigDataUrl, baseUrl).href, name:name});
        }
    }

    async function hubIgvTracks(hubUrl, ucscDb) {
        /* return a list of {url, name} of the files in a track hub that IGV can load, for the assembly ucscDb.
         * Handles single-file hubs ('useOneFile on') and hubs with genomes.txt and trackDb files. */
        var hubText = await fetchText(hubUrl);
        var stanzas = parseRaStanzas(hubText);
        var tracks = [];
        var hubStanza = stanzas[0] || {};

        if (hubStanza.useOneFile==="on") {
            // after a 'genome' stanza, all tracks belong to that genome
            var curGenome = null;
            var genomeStanzas = [];
            for (var st of stanzas.slice(1)) {
                if (st.genome)
                    curGenome = st.genome;
                else if (curGenome===ucscDb)
                    genomeStanzas.push(st);
            }
            addIgvTracks(genomeStanzas, hubUrl, tracks);
            var includes = hubText.match(/^\s*include\s+\S+/gm) || [];
            for (var inc of includes)
                await trackDbIgvTracks(new URL(inc.trim().split(/\s+/)[1], hubUrl).href, hubUrl, tracks, 1);
            return tracks;
        }

        if (!hubStanza.genomesFile)
            throw new Error("The hub.txt file "+hubUrl+" has no genomesFile line and is not a useOneFile hub.");
        var genomesUrl = new URL(hubStanza.genomesFile, hubUrl).href;
        var genomes = parseRaStanzas(await fetchText(genomesUrl));
        for (var gSt of genomes) {
            if (gSt.genome===ucscDb && gSt.trackDb) {
                var trackDbUrl = new URL(gSt.trackDb, genomesUrl).href;
                await trackDbIgvTracks(trackDbUrl, trackDbUrl, tracks, 0);
            }
        }
        return tracks;
    }

    var cIgvPort = "http://localhost:60151";

    async function igvIsRunning() {
        /* return true if IGV Desktop answers on its batch port. The response is opaque (no-cors), but the
         * fetch only fails if nothing listens on the port, or if the browser blocks the request (Safari, or
         * Chrome 142+ when the user denies 'local network access'). The timeout is long, as Chrome holds the
         * request while its permission prompt is open. A port without a listener fails right away. */
        var ctrl = new AbortController();
        var timer = setTimeout(function() { ctrl.abort(); }, 30000);
        try {
            await fetch(cIgvPort+"/echo", {mode:"no-cors", signal:ctrl.signal});
            return true;
        } catch (e) {
            return false;
        } finally {
            clearTimeout(timer);
        }
    }

    async function igvSendTracks(tracks, ucscDb) {
        /* send track URLs to a running IGV Desktop with its batch port 'load' command, in chunks so the
         * URL does not get too long. The genome is only sent with the first chunk, so IGV switches to it once. */
        var chunkSize = 20;
        for (var i=0; i<tracks.length; i+=chunkSize) {
            var chunk = tracks.slice(i, i+chunkSize);
            var url = cIgvPort+"/load?merge=true"+
                "&file="+encodeURIComponent(chunk.map(function(t) {return t.url;}).join(","))+
                "&name="+encodeURIComponent(chunk.map(function(t) {return t.name;}).join(","));
            if (i===0)
                url += "&genome="+encodeURIComponent(ucscDb);
            await fetch(url, {mode:"no-cors"});
        }
    }

    function igvEsc(s) {
        /* escape a string for HTML */
        return String(s).replace(/[&<>"']/g, function(c) {
            return {"&":"&amp;", "<":"&lt;", ">":"&gt;", "\"":"&quot;", "'":"&#39;"}[c]; });
    }

    function igvShowHelpDialog(tracks, ucscDb, retryFunc, errMsg) {
        /* explain how to start IGV Desktop, with the list of URLs for loading the files by hand. Uses its
         * own dialog element: showDialogBox() would replace the dataset dialog that may be open below. */
        $("#tpIgvDialog").remove();
        var htmls = [];
        htmls.push("<div id='tpIgvDialog' title='Open in IGV Desktop'>");
        if (errMsg) {
            htmls.push("<p><b>Error:</b> "+igvEsc(errMsg)+"</p>");
        } else {
            htmls.push("<p>IGV Desktop is not running on this computer, or this web browser cannot connect to it.</p>");
            htmls.push("<ol>");
            htmls.push("<li>Start IGV Desktop. If you do not have it yet, download it from ");
            htmls.push("<a target=_blank href='https://igv.org/download/'>igv.org/download</a>.</li>");
            htmls.push("<li>In IGV, check that <i>View &gt; Preferences &gt; Advanced &gt; Enable port</i> is on, with port 60151 (this is the default).</li>");
            htmls.push("<li>Click <i>Try again</i> below. If your web browser asks whether this page may access other apps and devices on your computer or local network, allow it.</li>");
            htmls.push("</ol>");
            htmls.push("<p>If you blocked this before: click the icon left of the address bar, open the site settings and allow <i>Local network access</i>, then reload the page.</p>");
            htmls.push("<p>Safari does not allow web pages to connect to IGV. Use Chrome, Edge or Firefox, or load the files by hand.</p>");
        }
        if (tracks && tracks.length!==0) {
            htmls.push("<p>To load the files by hand: in IGV, select the genome <b>"+igvEsc(ucscDb)+"</b>, then ");
            htmls.push("<i>File &gt; Load from URL</i> and paste one of these URLs (you can also paste several, separated by commas):</p>");
            var urls = tracks.map(function(t) {return t.url;}).join("\n");
            htmls.push("<textarea readonly style='width:100%; height:150px; font-size:11px; white-space:pre'>"+
                igvEsc(urls)+"</textarea>");
        }
        htmls.push("</div>");
        $(document.body).append(htmls.join(""));

        var buttons = [];
        if (retryFunc)
            buttons.push({text:"Try again", click:function() { $(this).dialog("close"); retryFunc(); }});
        buttons.push({text:"Close", click:function() { $(this).dialog("close"); }});
        $("#tpIgvDialog").dialog({modal:true, width:Math.min(700, $(window).width()-40), buttons:buttons});
    }

    async function onIgvLinkClick(ev) {
        /* user clicked an 'Open in IGV' link or button: load the hub, send its files to IGV Desktop */
        ev.preventDefault();
        var el = $(ev.currentTarget);
        var hubUrl = decodeURIComponent(el.attr("data-hub"));
        var ucscDb = decodeURIComponent(el.attr("data-db"));
        // the status goes into the note next to the link, if there is one, or into a dialog
        var noteEl = el.nextAll(".tpIgvNote").first();
        function setStatus(msg) {
            if (noteEl.length!==0)
                noteEl.text(msg);
        }

        var tracks = null;
        setStatus("(loading track list...)");
        try {
            tracks = await hubIgvTracks(hubUrl, ucscDb);
        } catch (e) {
            setStatus("(IGV Desktop must be running)");
            igvShowHelpDialog(null, ucscDb, null, "Could not read the track hub: "+e.message);
            return false;
        }
        if (tracks.length===0) {
            setStatus("(IGV Desktop must be running)");
            igvShowHelpDialog(null, ucscDb, null, "The track hub has no files for "+ucscDb+" that IGV can load.");
            return false;
        }

        async function sendToIgv() {
            setStatus("(connecting to IGV...)");
            if (!(await igvIsRunning())) {
                setStatus("(IGV Desktop must be running)");
                igvShowHelpDialog(tracks, ucscDb, sendToIgv);
                return;
            }
            setStatus("(sending "+tracks.length+" files to IGV...)");
            try {
                await igvSendTracks(tracks, ucscDb);
            } catch (e) {
                setStatus("(IGV Desktop must be running)");
                igvShowHelpDialog(tracks, ucscDb, sendToIgv);
                return;
            }
            var doneMsg = tracks.length+" files sent to IGV, switch to the IGV window to see them.";
            if (noteEl.length!==0)
                setStatus("- "+doneMsg);
            else
                alert(doneMsg);
        }
        await sendToIgv();
        return false;
    }

    function onXenaButtonClick(ev) {
        /* run when the user clicks the xena button */
        var geneInfos = db.conf.quickGenes;
        var syms  = []
        if (geneInfos!=undefined) {
            for (var i = 0; i < geneInfos.length; i++)
                syms.push( geneInfos[i][0] ); // make array of symbols
        }

        var actSym = null;
        var actMeta = null;
        if (gLegend.type==="expr")
            actSym = gLegend.geneSym;
        else
            actMeta = gLegend.metaInfo.label;

        if (syms.length===0 && actSym===null) {
            alert("Sorry, the view is not colored by a gene and there are no 'Dataset genes' "+
                   " defined, so there are no genes active "+
                "that could be shown on the heatmap. Please color by a gene first, "+
                "then click the button again.");
            return;
        }

        var fullUrl = makeXenaUrl(db.conf.labelField, syms, actSym, actMeta);
        //if (!db.xenaWin)
        db.xenaWin = window.open(fullUrl, 'xenaTab');
        //else
            //db.xenaWin.location.href = fullUrl;
        return false;
    }

    function openCurrentDataset() {
        /* open dataset dialog with current dataset highlighted */
        $(this).blur();  // remove focus = tooltip disappears
        var parentNames = db.name.split("/");
        parentNames.pop();
        var newPath = cbUtil.dataUrl([parentNames.join("/"), "dataset.json"]);
        cbUtil.loadJson(newPath, function(parentConf) {
            openDatasetDialog(parentConf, db.name);
        });
    }

    function switchToHeat() {
       /* hide the renderer and legend and put the heatmap over them */
       renderer.div.style.display = 'none';
       $("#tpLegendBar").hide();
              
       var heatLeft = metaBarWidth+metaBarMargin;
       var heatWidth = window.innerWidth - heatLeft - 3;
       var heatTop  = menuBarHeight + toolBarHeight;
       var heatHeight  = window.innerHeight - heatTop;

       let divEl = document.createElement('div'); 
       divEl.style.position = "absolute";
       divEl.style.overflow = "scroll";
       divEl.style.left = heatLeft+"px";
       divEl.style.top = heatTop+"px";
       divEl.style.width = heatWidth+"px";
       divEl.style.height = heatHeight+"px";
       divEl.id = "tpHeat";

       document.body.appendChild(divEl);

       let geneIds = [];
       if (db.geneCount < 200)
           geneIds = db.allGeneIds();
       else {
          if (db.conf.quickGenes) {
              for (let qg of db.conf.quickGenes)
                  geneIds.push(qg[0]);
          }
       }

       if (!geneIds || geneIds.length===0) {
           alert("No quick genes are defined. Heatmaps currently only work on pre-defined gene sets.");
           return;
       }

       let metaName = getActiveColorField();

       var heatArgs = {mainRenderer: renderer};
       var isDisplayHeatmap = db.conf.display === "heatmap";
       var hasCoords = db.conf.coords && db.conf.coords.length > 0;
       if (!isDisplayHeatmap || hasCoords)
           heatArgs.onClose = removeHeatmap;
       var heatmap = new MaxHeat(divEl, heatArgs);
       db.heatmap = heatmap;
       db.heatmap.exprData = null;

       function onExprDataDoneHeat(exprData) {
           plotHeatmap(divEl, metaName, exprData);
       }

       loadGroupedExprData(db.heatmap.exprData, geneIds, metaName, null, onExprDataDoneHeat);
    }

    function useGeneDropdown() {
        /* Use a searchable dropdown (all genes pre-populated) rather than a
         * typeahead, when the gene list is small enough to fit comfortably. */
        if (db.conf.atacSearch) return false;
        return db.geneCount && db.geneCount <= 300;
    }

    function activateGeneCombo(id, onGeneComboChange) {
    /* initialize the gene search combo box. Uses a select2 dropdown with all
     * options pre-populated for small gene sets; selectize typeahead otherwise. */
        var comboLoad = comboLoadGene;
        if (db.conf.atacSearch) {
            comboLoad = comboLoadAtac;
            getById("tpPeakListUpstream").addEventListener("click", onPeakUpstream);
            getById("tpPeakListAll").addEventListener("click", onPeakAll);
            getById("tpPeakListNone").addEventListener("click", onPeakNone);
            activateTooltip("#tpPeakListButtons > button");

        }

        if (useGeneDropdown()) {
            var selectEl = getById(id);
            var geneIds = db.allGeneIds();
            var opts = [];
            for (var i=0; i<geneIds.length; i++)
                opts.push(db.getGeneInfo(geneIds[i]));
            opts.sort(function(a, b) { return a.sym.localeCompare(b.sym); });
            var placeholder = selectEl.getAttribute("placeholder") || "";
            var html = ['<option value=""></option>'];
            for (var j=0; j<opts.length; j++) {
                var text = opts[j].sym;
                if (opts[j].sym !== opts[j].id)
                    text = opts[j].sym + " (" + opts[j].id + ")";
                html.push('<option value="'+opts[j].id+'">'+text+'</option>');
            }
            selectEl.innerHTML = html.join("");
            var widthStr = selectEl.style.width || "240px";
            if (db.conf.display === "heatmap") {
                // Use chosen for heatmap datasets so the dropdown matches the Annotation tab styling
                $("#"+id).chosen({
                    inherit_select_classes: true,
                    disable_search_threshold: 0,
                    width: widthStr,
                    placeholder_text_single: placeholder
                }).on("change", onGeneComboChange);
            } else {
                $("#"+id).select2({
                    placeholder: placeholder,
                    allowClear: true,
                    width: widthStr
                }).on("change", onGeneComboChange);
            }
            return;
        }

        var select = $("#"+id).selectize({
                maxItems: 1,
                valueField : 'id',
                labelField : 'text',
                searchField : 'text',
                closeAfterSelect: true,
                load : comboLoad,
                render : {option : comboRender }
        });

        select.on("change", onGeneComboChange);
    }

    function onGeneExprSubsplitComboChange(ev, choice) {
        /* gene expression viewer: called when user changes the subsplit meta field combo box */
        var geneIds = exprPlotGeneIds();
        db.exprData = null;
        if (geneIds.length > 0)
            buildGeneExprPlotsAddGenes(geneIds, null);
    }

    function syncSubsplitCombo() {
        /* disable whichever field is selected in the main split combo from appearing in subsplit */
        var mainVal = $("#tpGeneExprMetaCombo").val();
        var subsplitSel = $("#tpGeneExprSubsplitCombo");
        subsplitSel.find("option").prop("disabled", false);
        if (mainVal) {
            subsplitSel.find("option[value='" + mainVal + "']").prop("disabled", true);
            if (subsplitSel.val() === mainVal) {
                subsplitSel.val("tpMetaVal_none").trigger("chosen:updated");
            }
        }
        subsplitSel.trigger("chosen:updated");
    }

    function onGeneExprMetaComboChange(ev, choice) {
        /* gene expression viewer: called when user changes the meta field combo box */
        var fieldId = parseInt(choice.selected.split("_")[1]);
        var metaName = db.getMetaFields()[fieldId].name;
        debug("changed meta on gene expr view to "+metaName, ev);
        syncSubsplitCombo();
        buildGeneExprPlotsAddGenes(null, metaName);
    }

    function onGeneExprGeneComboChange(ev) {
        /* on the expr dot plot viewer: user selected a gene */
        var geneId = ev.target.value;
        if (geneId==="") // "" = user deleted the gene.
            return;
        buildGeneExprPlotsAddGenes([geneId], null);
    }

    function updatePerturbCount(selectedIdx, valCounts, totalCells) {
        /* Update the cell count label next to the perturbation filter dropdown. */
        var el = document.getElementById("tpExprPerturbCount");
        if (!el) return;
        if (selectedIdx === null || selectedIdx === undefined) {
            el.textContent = totalCells.toLocaleString() + " cells total";
        } else {
            var n = valCounts[selectedIdx][1];
            var pct = (n / totalCells * 100).toFixed(2);
            el.textContent = n.toLocaleString() + " / " + totalCells.toLocaleString() + " cells (" + pct + "%)";
        }
    }

    function onExprPerturbFilterChange() {
        /* dot plot viewer: user changed the perturbation filter dropdown */
        var perturbCombo = document.getElementById("tpExprPerturbCombo");
        if (perturbCombo && db.conf.perturbationField) {
            var val = perturbCombo.value;
            var pfi = db.findMetaInfo(db.conf.perturbationField);
            var pvc = pfi ? (pfi.valCounts || []) : [];
            if (!val || val === "tpPerturb_none") {
                updatePerturbCount(null, pvc, db.conf.sampleCount);
            } else {
                var idx = parseInt(val.split("_")[1]);
                updatePerturbCount(idx, pvc, db.conf.sampleCount);
            }
        }
        var geneIds = exprPlotGeneIds();
        db.exprData = null; // force full reload so mask is rebuilt for all genes
        if (geneIds.length > 0)
            buildGeneExprPlotsAddGenes(geneIds, null);
    }

    function buildDotGeneData(exprArr, locusStr, geneDesc, metaArr, metaCount, cellMask) {
        /* Aggregate a full-precision (or dequantized) per-cell expression vector into a geneData
           object with gene-related attributes, exprMin, exprMax and dotRows. Shared by the live
           full-precision path (promiseGeneSplitByMeta) and the quantized plot-matrix path
           (promiseGeneFromPlotMatrix), so both feed the dot/violin plot through the same aggregation
           code. geneData.dotRows is an array of [cellCount, zeroPerc, avg]. */
        let res = cellMask ? splitExprByMetaMasked(metaArr, metaCount, exprArr, cellMask)
                           : splitExprByMeta(metaArr, metaCount, exprArr);

        let metaToExpr = res[0];
        let exprMin = res[1];
        let exprMax = res[2];
        let dotData = calcDotData(metaToExpr, false);

        let geneData = {};
        geneData.dotRows = dotData.rows;
        geneData.exprMin = exprMin;
        geneData.exprMax = exprMax;
        geneData.avgMin = dotData.avgMin;
        geneData.avgMax = dotData.avgMax;
        geneData.geneId = locusStr;
        geneData.geneDesc = geneDesc;
        return geneData;
    }

    function promiseGeneSplitByMeta(locusStr, onProgress, metaArr, metaCount, cellMask) {
        /* A promise for loading the gene data and calculation average expression per meta data value.
           Resolves with a geneData object with gene-related attributes, exprMin, exprMax and dotRows.  */
        /* geneData.dotRows is an array of [cellCount, zeroPerc, avg] */
        return new Promise(function(resolve, reject) {

            function gotGeneData(exprArr, decArr, locusStr, geneDesc, binInfo) {
                /* called when the expression vector has been loaded and binning is done */
                debug("Promise - Received expression vector, for "+locusStr+", desc: "+geneDesc);
                exprStatusThen("progressBarExpr", "Calculating averages for "+locusStr+"...", function() {
                    resolve(buildDotGeneData(exprArr, locusStr, geneDesc, metaArr, metaCount, cellMask));
                }, reject);
            }

            db.loadExprAndDiscretize(locusStr, gotGeneData, onProgress, "none",
                function(msg) { reject(new Error(msg)); });
        });
    }

    // Index into exprMatrix.plot.bin, {gene: [byteOffset, byteLength]}, for the dataset at
    // gPlotMatrixUrl. It holds the download while it runs, so the genes of one dot plot share it,
    // and it is tied to the dataset, as the user can switch datasets without reloading the page.
    var gPlotMatrixUrl = null;
    var gPlotMatrixPromise = null;

    function plotIndexAddNames(index) {
        /* cbBuild keys the index like exprMatrix.json: "ENSG...|SOD1" when the matrix has both an
           ID and a symbol. The dot plot asks for the ID or the symbol alone, so add both as keys. */
        let keys = Object.keys(index);
        for (let key of keys) {
            let pipePos = key.indexOf("|");
            if (pipePos===-1)
                continue;
            let geneId = key.slice(0, pipePos);
            let sym = key.slice(pipePos+1);
            if (index[geneId]===undefined)
                index[geneId] = index[key];
            if (index[sym]===undefined)
                index[sym] = index[key];
        }
        return index;
    }

    function loadPlotMatrixIndex(onDone) {
        /* Lazily fetch the index for the quantized plot-only matrix (exprMatrix.plot.json), once per
           dataset. Calls onDone(index) where index is null if the dataset has no plot matrix or the
           index could not be loaded. */
        if (!db.conf.hasPlotMatrix) {
            onDone(null);
            return;
        }
        if (gPlotMatrixPromise===null || gPlotMatrixUrl!==db.url) {
            gPlotMatrixUrl = db.url;
            var url = cbUtil.joinPaths([db.url, "exprMatrix.plot.json"]);
            gPlotMatrixPromise = new Promise(function(resolve) {
                $.getJSON(url)
                    .done(function(index) { resolve(plotIndexAddNames(index)); })
                    .fail(function() {
                        console.warn("Could not load exprMatrix.plot.json, falling back to full-precision matrix");
                        resolve(null); // kept, so we don't retry the failed fetch on every gene
                    });
            });
        }
        gPlotMatrixPromise.then(onDone);
    }

    function gunzipAndConvertQuantized(comprData, sampleCount) {
        /* Inflate one record from the quantized plot matrix and dequantize it back to a Float32Array.
           Mirrors gunzipAndConvert() in cbData.js, but the record carries a min/max float32 header
           after the desc instead of a type byte, and the payload is 1 byte/cell (uint8) instead of
           4 bytes/cell -- see exprEncodeQuantized() in cellbrowser.py for the exact format. Uses
           .slice() (not offset views into the shared inflate buffer) so the Float32Array read of
           min/max is always 4-byte aligned, regardless of descLen's parity. */
        let buf = pako.inflate(comprData);

        let descLen = cbUtil.baReadUint16(buf, 0);
        let descArr = buf.slice(2, 2+descLen);
        let geneDesc = String.fromCharCode.apply(null, descArr);

        let headerEnd = 2 + descLen;
        let minMaxBytes = buf.slice(headerEnd, headerEnd+8);
        let minMax = new Float32Array(minMaxBytes.buffer);
        let minVal = minMax[0];
        let maxVal = minMax[1];

        let qArr = buf.slice(headerEnd+8, headerEnd+8+sampleCount);

        let exprArr = new Float32Array(sampleCount);
        if (maxVal > minVal) {
            let scale = (maxVal - minVal) / 255.0;
            for (let i = 0; i < sampleCount; i++)
                exprArr[i] = minVal + qArr[i] * scale;
        } else {
            exprArr.fill(minVal);
        }
        return [exprArr, geneDesc];
    }

    function promiseGeneFromPlotMatrix(locusStr, onProgress, metaArr, metaCount, cellMask, plotIndex) {
        /* A promise for loading one gene's expression from the reduced-precision plot-only matrix and
           aggregating it the same way as promiseGeneSplitByMeta. Used only for the dot/violin plot on
           very large datasets, for cases the dotplot cache doesn't cover (custom split field, subsplit,
           perturbation filter, or a gene outside quickGenes) -- never for coloring or hover, which keep
           using the full-precision matrix via promiseGeneSplitByMeta. */
        return new Promise(function(resolve, reject) {
            let geneInfo = plotIndex[locusStr];
            if (!geneInfo) {
                reject(new Error("gene "+locusStr+" not found in exprMatrix.plot.json"));
                return;
            }
            let start = geneInfo[0];
            let end = geneInfo[0] + geneInfo[1];
            let url = cbUtil.joinPaths([db.url, "exprMatrix.plot.bin"]);

            function onDone(comprData) {
                exprStatusThen("progressBarExpr", "Calculating averages for "+locusStr+"...", function() {
                    let decoded = gunzipAndConvertQuantized(comprData, metaArr.length);
                    let exprArr = decoded[0];
                    let geneDesc = decoded[1];
                    // cbBuild stores the gene ID as the desc; show the symbol, like loadExprAndDiscretize
                    let geneInfo = db.geneOffsets[geneDesc];
                    if (geneDesc.charAt(0)!=='[' && geneInfo && geneInfo[2])
                        geneDesc = geneInfo[2];
                    resolve(buildDotGeneData(exprArr, locusStr, geneDesc, metaArr, metaCount, cellMask));
                }, reject);
            }

            function onError(msg) { reject(new Error(msg)); }

            cbUtil.loadFile(url+"?"+locusStr, Uint8Array, onDone, onProgress, locusStr, start, end, onError);
        });
    }

    function promiseMeta(metaName, onProgress) {
        /* a promise for loading the meta data. Resolves with a metaInfo object that has an .arr attribute. */
        return new Promise(function(resolve, reject) {
            var metaInfo = db.findMetaInfo(metaName);
            // don't do anything if the data has already been loaded
            if (metaInfo.arr !== undefined) {
                debug("Promise: meta data already loaded")
                resolve(metaInfo);
                return;
            }

            function gotMetaArray(metaArr, metaInfo) {
                debug("Promise: meta data finished loading")
                metaInfo.arr = metaArr;
                resolve(metaInfo);
            }

            db.loadMetaVec(metaInfo, gotMetaArray, onProgress, {}, db.conf.binStrategy,
                function(msg) { reject(new Error(msg)); });
        });
    }

    function calcMedianQuart(arr) {
        /* given array, return obj with .quart1, .median, .quart3. For a barchart */
        arr = arr.sort(function(a, b){ return a-b; }); // why is the function necessary? does sort() not sort numerically?
        let arrLen = arr.length;
        let quartSize = 1/6; // quartile = partition number space into 6 equal parts

        let ret = {};
        ret.median = arr[Math.round(arrLen*0.5)];

        ret.quart1 = arr[Math.round(arrLen*1*quartSize)];
        ret.quart2 = arr[Math.round(arrLen*2*quartSize)];
        ret.quart3 = arr[Math.round(arrLen*3*quartSize)];
        ret.quart4 = arr[Math.round(arrLen*4*quartSize)];
        ret.count = arr.length;
        if(DEBUG) console.log(ret);
        return ret;
    }

    function plotBarchartAxis(htmls, labelWidth, chartWidth, minY, minExpr, maxExpr) {
        /* add barchart axis to htmls as svg elements */
        let x1 = labelWidth;
        let x2 = chartWidth;
        let y1 = minY;
        let y2 = minY;
        htmls.push("<line x1='"+x1+"' y1='"+y1+"' x2='"+x2+"' y2='"+y2+"' stroke='black' stroke-width='2'/>");

        // left start tick
        y1 = minY-5;
        y2 = minY+5;
        x1 = x2 = labelWidth;
        htmls.push("<line x1='"+x1+"' y1='"+y1+"' x2='"+x2+"' y2='"+y2+"' stroke='black' stroke-width='1'/>");

        // right end tick
        x1 = x2 = chartWidth;
        htmls.push("<line x1='"+x1+"' y1='"+y1+"' x2='"+x2+"' y2='"+y2+"' stroke='black' stroke-width='1'/>");

        // min label
        let x = labelWidth;
        let y = minY - 8;
        let label = minExpr;
        htmls.push("<text font-family='sans-serif' font-size='12' fill='black' text-anchor='middle' x='"+x+"' y='"+y+"'>"+label+"</text>");
        // max label
        x = chartWidth;
        label = maxExpr;
        htmls.push("<text font-family='sans-serif' font-size='12' fill='black' text-anchor='middle' x='"+x+"' y='"+y+"'>"+label+"</text>");
    }

    function plotOneBarchartSvg(htmls, labelWidth, minY, minX, maxX, scaleFact, rowIdx, label, dataSumm) {
        /* add SVG elements for one barchart to htmls */
        let barchartHeight = 40;
        let x = 20;
        let y = minY+(rowIdx*barchartHeight);
        htmls.push("<text font-family='sans-serif' font-size='14' fill='black' text-anchor='left' x='"+x+"' y='"+y+"'>"+label+"</text>");

        // draw a rectangle from second to third quartile
        y -= 15;
        let barWidth = Math.round(scaleFact*(dataSumm.quart3-dataSumm.quart2));
        let barStart = labelWidth+Math.round(scaleFact*(dataSumm.quart2));
        let barHeight = 15;
        x = barStart;
        let fillHex = "DDDDDD";
        htmls.push("<rect width='"+barWidth+"' height='"+barHeight+"' fill='#"+fillHex+"' x='"+x+"' y='"+y+"'></rect>");

        // a line from first to fourth quartile
        y = minY+(rowIdx*barchartHeight)-0.5*barHeight;
        let y1 = y;
        let y2 = y;
        let x1 = labelWidth+Math.round(scaleFact*(dataSumm.quart1));
        let x2 = labelWidth+Math.round(scaleFact*(dataSumm.quart4));
        htmls.push("<line x1='"+x1+"' y1='"+y1+"' x2='"+x2+"' y2='"+y2+"' stroke='black' stroke-width='2'/>");

        if(DEBUG) console.log("<rect width='"+barWidth+"' height='"+barHeight+"' fill='#"+fillHex+"' x='"+x+"' y='"+y+"'></rect>");
    }

    function buildExprBarcharts(parentDomId, metaToExpr, metaLabels, exprMin, exprMax) {
        /* plot barcharts on the expression viewer */
        let htmls = [];
        let parentEl = getById(parentDomId);

        let metaCount = metaToExpr.length;
        let chartHeight = metaCount*40;
        let chartWidth = parentEl.getBoundingClientRect().width;
        htmls.push("<svg xmlns='http://www.w3.org/2000/svg' height='"+chartHeight+"' width='"+chartWidth+"'>");

        let minY = 20;
        let labelWidth = 150;
        plotBarchartAxis(htmls, labelWidth, chartWidth, minY, exprMin, exprMax);

        let minX = 0;
        let maxX = chartWidth;
        let scaleFact = (maxX-minX)/(exprMax-exprMin);

        minY+=30;

        for (let i=0; i < metaToExpr.length; i++) {
            if(DEBUG) console.log(metaLabels[i]);
            let exprArr = metaToExpr[i];
            let dataSumm = calcMedianQuart(exprArr);
            plotOneBarchartSvg(htmls, labelWidth, minY, minX, maxX, scaleFact, i, metaLabels[i], dataSumm);
        }
        htmls.push("</svg>");
        parentEl.innerHTML = htmls.join("");
    }

    function buildExprViolins(parentDomId, metaToExpr, metaLabels, exprMax) {
        /* plot the violin plots on the expression viewer */
            // first make the canvas DOM objects...
            let htmls = [];
            for (let i=0; i < metaToExpr.length; i++) {
                htmls.push("<div class='tpExprViolin' id='tpExprViolin_"+i+"'>");
                htmls.push("<canvas style='width:200px;height:150px' class='tpExprViolinCanvas' id='tpExprViolinCanvas_"+i+"'></canvas>");
                htmls.push("</div>"); // violin
            }
            getById(parentDomId).innerHTML = htmls.join("");

            // then fill them with violin plots

            let vioData = {};

            for (let i=0; i < metaToExpr.length; i++) {
                var exprArr = metaToExpr[i];

                // if the arrays are very big, just sample to 10k points - violin plots are too slow
                let sampleSize = 10000;
                let exprLen = exprArr.length;
                if (exprLen > sampleSize) {
                    exprArr = arrSample(exprArr, sampleSize);
                }

                let labelLines = [[metaLabels[i], exprLen+" cells"]];
                let dataList = [exprArr];
                let violinData = {
                  labels : labelLines,
                  datasets: [{
                    data : dataList,
                    label: 'Mean',
                    backgroundColor: 'rgba(255,0,0,0.5)',
                    borderColor: 'red',
                    borderWidth: 1,
                    outlierColor: '#999999',
                    padding: 7,
                    itemRadius: 1
                  }]
                };

                vioData[i] = violinData;
            }

            let optDict = {
                maintainAspectRatio: false,
                legend: { display: false },
                title: { display: false }
            };

            // finally build the charts
            window.violinCharts = [];

            window.setTimeout(function() {
                for (let i=0; i < metaToExpr.length; i++) {
                    const ctx = getById("tpExprViolinCanvas_"+i).getContext("2d");
                        if(DEBUG) console.time("violinDraw_"+i);
                        window.violinCharts.push( new Chart(ctx, {
                            type: 'violin',
                            data: vioData[i],
                            options: optDict,
                            scales : {
                                y : {
                                    max : exprMax
                                }
                            }
                        }));
                        if(DEBUG) console.timeEnd("violinDraw_"+i);
                }
            }, 5);
    }

    function stringEmptyLabel(s) {
        /* return the string or alternatively a human-readable indicator that it's empty */
        if (s==="")
            return "(empty)"
        else
            return s;
    }

    function svgMaxTextLength(parentEl, fontSize, strings, fontWeight) {
        // return maximum width in SVG pixels of array of strings. fontWeight is optional, e.g. "bold" */
        let htmls = [];
        let chartHeight = 500;
        let chartWidth = 500;
        let weightAttr = fontWeight ? " font-weight='"+fontWeight+"'" : "";
        htmls.push("<svg xmlns='http://www.w3.org/2000/svg' height='"+chartHeight+"' width='"+chartWidth+"'>");
        for (let i=0; i < strings.length; i++) {
            let label = stringEmptyLabel(strings[i]);
            let x = 1;
            let y = 20;
            htmls.push("<text class='tpTestString' font-family='sans-serif'"+weightAttr+" font-size='"+fontSize+"' fill='transparent' x='"+x+"' y='"+y+"'>"+label+"</text>");
        }
        htmls.push("</svg>");

        parentEl.innerHTML = htmls.join("");

        let domEls = document.getElementsByClassName("tpTestString");
        let maxWidth = 0;
        for (let el of domEls) {
            maxWidth = Math.max(maxWidth, el.getBoundingClientRect().width);
        }

        return maxWidth;
    }

    function plotDotRowLabels(htmls, minX, minY, rowDist, labels, fill, fontSize) {
        /* plot the names of the meta values downwards on the left. The hover box is in buildExprDotplot. */
        let x = minX;
        for (let i=0; i < labels.length; i++) {
            let label = stringEmptyLabel(labels[i]);
            let y = minY+(i*rowDist)+fontSize;
            htmls.push("<text class='tpExprRowLabel' data-row='"+i+"' font-family='sans-serif' font-size='"+fontSize+"' fill='"+fill+"' "+
                "alignment-baseline='bottom' text-anchor='start' x='"+x+"' y='"+y+"'>"+label+"</text>");
        }
    }

    function plotDotColumnLabels(htmls, minX, minY, xDist, geneSyms, fill) {
        /* plot the names of the genes rightwards at the top and slanted. Returns the maximum height of them */
        let y = minY-10;
        let fontSize = 14;

        for (let i=0; i < geneSyms.length; i++) {
            let label = geneSyms[i];
            let x = minX+(i*xDist)+(fontSize);
            htmls.push("<text class='tpExprColLabel' data-gene='"+label+"' data-col='"+i+"' font-family='sans-serif' font-weight='bold' font-size='"+
                    fontSize+"' fill='"+fill+"' transform='translate("+x+", "+y+
                    ") rotate(45)' alignment-baseline='bottom' text-anchor='end'>ⓧ&nbsp;"+label+"</text>");
        }
    }

    function plotDotColumnLabelsAutoSize(parentEl, htmls, minX, minY, xDist, geneSyms) {
        /* plot the the names of the genes at the top. return [height, shift], shift is how far
         * everything right of the row labels was moved so the slanted gene names stay on the page */
        // we need to know the height of the gene name boxes, so plot these in white and measure their height
        let htmls2 = [];
        let chartHeight = 500;
        let chartWidth = 500;
        htmls2.push("<svg xmlns='http://www.w3.org/2000/svg' height='"+chartHeight+"' width='"+chartWidth+"'>");
        plotDotColumnLabels(htmls2, minX, 300, xDist, geneSyms, "white");
        htmls2.push("</svg>");

        parentEl.innerHTML = htmls2.join("");

        let svgLeft = parentEl.firstChild.getBoundingClientRect().left;
        let domEls = document.getElementsByClassName("tpExprColLabel");
        let maxHeight = 0;
        let minLeft = minX;
        for (let el of domEls) {
            let rect = el.getBoundingClientRect();
            maxHeight = Math.max(maxHeight, rect.height);
            minLeft = Math.min(minLeft, rect.left-svgLeft);
        }
        maxHeight += 10;

        parentEl.innerHTML = "";

        // long names, e.g. ENSMUSG00000101344.1_Gm29183, slant left past the row labels and off the page
        let shift = Math.max(0, 6-minLeft);

        // now that we know the height, plot them again
        let textColor = (lightMode === 1) ? "black" : "white";
        plotDotColumnLabels(htmls, minX+shift, minY+maxHeight, xDist, geneSyms, textColor);
        return [maxHeight, shift];
    }

    function plotDotCircles(htmls, syms, rowLabels, dotRows, leftPad, topPad, colDist, 
                                rowDist, maxDotSize, colors, cellCounts, avgMin, avgMax) {
        /* plot the circles of the dot plot. The hover box is in buildExprDotplot. */
        let rows = dotRows;

        let radius = maxDotSize/0.5;

        let binCount = colors.length;
        let binSize = (avgMax-avgMin)/binCount;

        for (let rowI=0; rowI < rows.length; rowI++) {
            let row = rows[rowI];

            for (let colI=0; colI < row.length; colI++) {
                let cellCount = cellCounts[rowI];
                let colData = row[colI];
                let nonZeroCount = colData[0];
                let avgExpr = colData[1];

                let y = topPad+(rowI*rowDist);
                let x = leftPad+(colI*colDist)+(0.5*colDist);

                let nonZeroPercent = 0;
                if (cellCount!==0)
                    nonZeroPercent = nonZeroCount / cellCount;
                let radius = Math.max(1, Math.round(nonZeroPercent*(maxDotSize*0.5)));

                let alpha = 0.7;

                // the highest value lands exactly on binCount, one past the last color: it got "#undefined".
                // If all averages are equal, binSize is 0 and the division gives NaN.
                let colBin = (binSize > 0) ? Math.min(binCount-1, Math.round((avgExpr-avgMin) / binSize)) : 0;
                let color = colors[colBin];

                htmls.push("<circle class='tpDotCircle' data-row='"+rowI+"' data-col='"+colI+"' cx='"+x+"' cy='"+y+"' r='"+radius+"' fill-opacity='"+alpha+"' fill='#"+color+"' />");
            }
        }
    }

    function plotLegend(htmls, avgMin, avgMax, legendX, legendY, colorPal, legendWidth, legendHeight, maxDotSize, textColor) {
        /* plot the legend at x, y*/
        if (!textColor) textColor = "black";
        htmls.push('<rect style="fill:transparent;stroke-width:0.3;stroke:'+textColor+'" x="'+legendX+'" y="'+legendY+'" width="'+(legendWidth)+'" height="'+legendHeight+'"/>');

        let titleX = legendX + 5;
        let titleY = legendY + 20;
        htmls.push("<text font-family='sans-serif' font-size='16' fill='"+textColor+"' text-anchor='start' x='"+titleX+"' y='"+titleY+"'>Average Expression (sum/cell#)</text>");

        titleY += 100;
        htmls.push("<text font-family='sans-serif' font-size='16' fill='"+textColor+"' text-anchor='start' x='"+titleX+"' y='"+titleY+"'>Expressed in Cells (non-zeroes)</text>");

        titleY += 85;
        htmls.push("<text font-family='sans-serif' font-size='14' fill='"+textColor+"' text-anchor='start' x='"+(titleX)+"' y='"+titleY+"'>Exact values on mouse-over</text>");

        // draw five circles and 0% and 100% percent values underneath
        let circlesY = legendY+150;
        let lastCircleX = 0;
        for (let i=0; i < 5; i++) {
            let x = legendX+20+(i*30);
            let radius = Math.round(Math.max(1, (maxDotSize*0.5)*(i*0.2)));
            htmls.push("<circle fill-opacity='0.8' cx='"+x+"' cy='"+circlesY+"' r='"+radius+"' fill='"+textColor+"' />");
            lastCircleX = x;
        }

        let zeroX = legendX+10;
        let circleLabelY = legendY+150+30;
        htmls.push("<text font-family='sans-serif' font-size='14' fill='"+textColor+"' text-anchor='start' x='"+zeroX+"' y='"+circleLabelY+"'>0%</text>");
        htmls.push("<text font-family='sans-serif' font-size='14' fill='"+textColor+"' text-anchor='start' x='"+(lastCircleX-15)+"' y='"+circleLabelY+"'>100%</text>");

        let rectY = legendY+25;
        let rectX = legendX+10;
        let colCount = colorPal.length;
        let rectIncX = (legendWidth-20)/colCount;
        let lastRectX = 0;
        for (let i=0; i < colorPal.length; i++) {
            let colHex = colorPal[i];
            htmls.push('<rect style="fill:#'+colHex+';stroke-width:0;stroke:transparent" x="'+rectX+'" y="'+rectY+'" width="'+rectIncX+'" height="'+30+'"/>');
            rectX += rectIncX;
            lastRectX = rectX;
        }

        let minLabel = avgMin.toFixed(2);
        let maxLabel = avgMax.toFixed(2);

        let exprMinX = legendX+10;
        let avgLabelY = rectY+50;
        htmls.push("<text font-family='sans-serif' font-size='14' fill='"+textColor+"' text-anchor='start' x='"+exprMinX+"' y='"+avgLabelY+"'>"+minLabel+"</text>");
        htmls.push("<text font-family='sans-serif' font-size='14' fill='"+textColor+"' text-anchor='end' x='"+(lastRectX)+"' y='"+avgLabelY+"'>"+maxLabel+"</text>");

    }

    function exprDataRemoveGene(sym) {
        /* remove a gene from the dot plot expr data */
        let exprData = db.exprData;
        if (!exprData || gExprLoading) // a reload is running, it will replace the plot anyway
            return;
        let geneIdx = exprData.syms.indexOf(sym);
        if (geneIdx===-1)
            return;
        exprData.syms.splice(geneIdx, 1); // remove the symbol
        exprData.geneIds.splice(geneIdx, 1); // and the geneId
        gExprGeneIds = exprData.geneIds.slice();

        // remove the gene data
        let rowCount = exprData.rows.length;
        for (let rowIdx=0; rowIdx < rowCount; rowIdx+=1) {
            let row = exprData.rows[rowIdx];
            row.splice(geneIdx, 1);
        }
        
        exprDataUpdateMinMax(exprData);
    }

    function exprTipShow(lines, anchorEl) {
        /* show the dot plot hover box: one line per string, the first one in bold. It goes above and
         * to the right of anchorEl, so the hovered dot's own row and column stay visible, and flips to
         * the left or below where there is no room. */
        let tip = getById("tpExprTip");
        if (!tip) {
            tip = document.createElement("div");
            tip.id = "tpExprTip";
            getById("tpExprView").appendChild(tip);
        }
        tip.innerHTML = "";
        for (let i=0; i < lines.length; i++) {
            let lineEl = document.createElement("div");
            lineEl.textContent = lines[i]; // labels come from the dataset, so never as HTML
            if (i===0)
                lineEl.className = "tpExprTipTitle";
            tip.appendChild(lineEl);
        }
        tip.style.display = "block";

        let anchor = anchorEl.getBoundingClientRect();
        let gap = 10;
        let x = anchor.right + gap;
        if (x + tip.offsetWidth > window.innerWidth - 4)
            x = anchor.left - gap - tip.offsetWidth;
        let y = anchor.top - gap - tip.offsetHeight;
        if (y < 4)
            y = anchor.bottom + gap;
        tip.style.left = Math.max(4, x)+"px";
        tip.style.top = y+"px";
    }

    function exprTipHide() {
        /* hide the dot plot hover box and the row/gene highlight */
        let tip = getById("tpExprTip");
        if (tip)
            tip.style.display = "none";
        for (let el of document.querySelectorAll("#tpExprDotPlot .tpExprHi"))
            el.classList.remove("tpExprHi");
    }

    function exprHighlight(selector) {
        /* make a row label or gene name stand out while its dot is hovered */
        let el = document.querySelector("#tpExprDotPlot "+selector);
        if (el)
            el.classList.add("tpExprHi");
    }

    function onDotCircleHover(ev, minY, maxY, minX, maxX) {
        /* user hovers over the dotplot circle */
        if(DEBUG) console.log(ev);
        let target = ev.currentTarget;
        let cx = parseInt(target.getAttribute("cx"));
        let cy = parseInt(target.getAttribute("cy"));

        let xLine = document.getElementById("tpExprDotPlotXLine");
        xLine.setAttribute("x1", minX);
        xLine.setAttribute("y1", cy);
        xLine.setAttribute("x2", maxX);
        xLine.setAttribute("y2", cy);
        xLine.setAttribute("stroke", "#AAAAAA");

        let yLine = document.getElementById("tpExprDotPlotYLine");
        yLine.setAttribute("x1", cx);
        yLine.setAttribute("y1", minY);
        yLine.setAttribute("x2", cx);
        yLine.setAttribute("y2", maxY)
        yLine.setAttribute("stroke", "#AAAAAA");

        //let lineEl = document.createElement('line'); 
        //<line x1="0" y1="80" x2="100" y2="20" stroke="black" />
        //lineEl.setAttribute("x1", cx);
        //lineEl.setAttribute("y1", 0);
        //lineEl.setAttribute("x2", cx);
        //lineEl.setAttribute("y2", 100);
        //lineEl.setAttribute("stroke", "black");
        //lineEl.setAttribute("stroke-width", "1");

        //let svgEl = getById("tpExprDotPlot");
        //svgEl.appendChild(lineEl);
    }

    function buildExprDotplot(parentDomId, exprData) {
        /* create an svg under parentDomId that shows dot plots for each meta category */
        exprTipHide(); // a redraw replaces the hovered element, so its mouseout never comes
        let syms = exprData.syms;
        let cellCounts = exprData.cellCounts;
        let dotRows = exprData.rows;
        let metaLabels = exprData.metaLabels;
        let avgMin = exprData.allAvgMin;
        let avgMax = exprData.allAvgMax;

        let htmls = [];
        let parentEl = getById(parentDomId);

        let rowLabels = metaLabels;
        // let rowLabels = cloneArray(metaLabels);  // we'll sort this in place, so make a copy first
        //rowLabels.sort(function(a, b) { return naturalSort(a, b); });
        let rowCount = rowLabels.length;

        let colCount = syms.length;
        
        //                              topPad 
        //
        //                              col label
        //                              height
        //
        //  leftPad  <row label width> +<-colWidth--->+                     |  legendWidth     |
        //                             +              |                     |  & legendHeight  |
        //                             +  rowHeight ->|
        //                             +              |
        //
        let topPad = 6;
        let leftPad = 6;

        let maxDotSize = 30;
        let rowHeight = maxDotSize+4;
        let colWidth = maxDotSize+4;
        let legendWidth = 240;
        let legendHeight = 220;

        let cellCountColWidth = 50;

        let fontSize = 14;
        let rowLabelWidth = 10+svgMaxTextLength(parentEl, fontSize, rowLabels);
        // the bold header over the row labels must fit too, or it runs under the slanted gene names
        let headerLabel = exprData.metaFieldLabel ? exprData.metaFieldLabel.replace(/_/g, " ") : null;
        if (headerLabel)
            rowLabelWidth = Math.max(rowLabelWidth, 10+svgMaxTextLength(parentEl, fontSize, [headerLabel], "bold"));

        rowLabelWidth = Math.max(50, rowLabelWidth); // need some minimum width since the column labels are slanted to the left

        let colLabelSize = plotDotColumnLabelsAutoSize(parentEl, htmls, leftPad+rowLabelWidth, topPad, colWidth, syms);
        let colLabelHeight = colLabelSize[0]+10;
        rowLabelWidth += colLabelSize[1];
        let textColor = (lightMode === 1) ? "black" : "white";
        if (headerLabel)
            // y offset -20 (not -6): the row labels right below this start at exactly colLabelHeight,
            // so -6 left only a 14px baseline-to-baseline gap (equal to fontSize itself) -- the two
            // lines of text visually touched/overlapped. -20 gives ~28px, so the header reads as a
            // header and not as the first row, using the open space above rather than crowding below.
            htmls.push("<text font-family='sans-serif' font-weight='bold' font-size='"+fontSize+"' fill='"+textColor+
                "' alignment-baseline='bottom' text-anchor='start' x='"+leftPad+"' y='"+(topPad+colLabelHeight-20)+
                "'>"+headerLabel+"</text>");
        plotDotRowLabels(htmls, leftPad, colLabelHeight, rowHeight, rowLabels, textColor, fontSize);

        let colorPal = makeColorPalette(cDefGradPalette, 20);

        plotDotCircles(htmls, syms, rowLabels, dotRows, leftPad+rowLabelWidth, topPad+colLabelHeight, colWidth, rowHeight, maxDotSize, colorPal, cellCounts, avgMin, avgMax);

        let legendMinX = leftPad+rowLabelWidth+(colCount*colWidth)+(0.5*cellCountColWidth);
        plotLegend(htmls, avgMin, avgMax, legendMinX, topPad+colLabelHeight, colorPal, legendWidth, legendHeight, maxDotSize, textColor)

        let chartWidth = leftPad+rowLabelWidth+(colWidth*colCount)+legendWidth+cellCountColWidth+1; // +1 because the legend box can be 2 pixels wide
        let chartHeight = topPad+colLabelHeight+Math.max(legendHeight, rowCount*rowHeight);

        htmls.unshift("<svg id='tpExprDotPlot' xmlns='http://www.w3.org/2000/svg' height='"+chartHeight+"' width='"+chartWidth+"'>");

        // used for mouseover later. They are drawn over the dots, so they must not take the mouse,
        // or the dot gets a mouseout, the lines go away, it gets a mouseover again: flicker
        htmls.push('<line id="tpExprDotPlotXLine" pointer-events="none" x1="0" y1="0" x2="0" y2="0" stroke="transparent" stroke-width="1"/>');
        htmls.push('<line id="tpExprDotPlotYLine" pointer-events="none" x1="0" y1="0" x2="0" y2="0" stroke="transparent" stroke-width="1"/>');
        htmls.push("</svg>");

        parentEl.innerHTML = htmls.join("");

        // all cells in the plot, also the rows hidden by a split/subsplit filter, for the row-label percentages
        let totalCells = exprData.cellTotal || cellCounts.reduce(function(a, b) { return a+b; }, 0);
        let fmt = function(n) { return n.toLocaleString('en-US'); };

        $(".tpDotCircle").on("mouseover", function(ev) {
                    onDotCircleHover(ev, topPad+colLabelHeight-8, chartHeight, leftPad+rowLabelWidth, legendMinX-10);
                    let rowI = parseInt(this.getAttribute("data-row"));
                    let colI = parseInt(this.getAttribute("data-col"));
                    let cellCount = cellCounts[rowI];
                    let nonZeroCount = dotRows[rowI][colI][0];
                    let pct = (cellCount===0) ? 0 : Math.round(100*nonZeroCount/cellCount);
                    let lines = [syms[colI], stringEmptyLabel(rowLabels[rowI]),
                        "Expressed in "+fmt(nonZeroCount)+" of "+fmt(cellCount)+" cells ("+pct+"%)",
                        "Average expression: "+dotRows[rowI][colI][1].toFixed(2)];
                    if (exprData.perturbLabel)
                        lines.push("Perturbation: "+exprData.perturbLabel);
                    exprTipShow(lines, this);
                    exprHighlight(".tpExprRowLabel[data-row='"+rowI+"']");
                    exprHighlight(".tpExprColLabel[data-col='"+colI+"']");
                } );
        $(".tpDotCircle").on("mouseout", function(ev) {
                    document.getElementById("tpExprDotPlotXLine").setAttribute("stroke", "transparent");
                    document.getElementById("tpExprDotPlotYLine").setAttribute("stroke", "transparent");
                    exprTipHide();
                } );

        $(".tpExprRowLabel").on("mouseover", function(ev) {
                    let rowI = parseInt(this.getAttribute("data-row"));
                    let pct = (totalCells===0) ? 0 : 100*cellCounts[rowI]/totalCells;
                    let ofWhat = exprData.perturbLabel ? "the "+exprData.perturbLabel+" cells" : "all cells";
                    exprTipShow([stringEmptyLabel(rowLabels[rowI]),
                        fmt(cellCounts[rowI])+" cells ("+pct.toFixed(1)+"% of "+ofWhat+")"], this);
                } );
        $(".tpExprColLabel").on("mouseover", function(ev) {
                    exprTipShow([this.getAttribute("data-gene"), "Click to remove this gene from the plot"], this);
                } );
        $(".tpExprRowLabel, .tpExprColLabel").on("mouseout", exprTipHide);

        function onExprColLabelClick(ev) {
            exprTipHide(); // the label is redrawn, so it never gets its mouseout
            var geneSym = ev.target.getAttribute("data-gene");
            exprDataRemoveGene(geneSym);
            buildExprDotplot("tpExprViewPlot", exprData); 
            //selectizeSetValue("tpGeneExprGeneCombo", geneSym); // clear the dropdown box
            selectizeClear("tpGeneExprGeneCombo"); // clear the dropdown box
        }

        $(".tpExprColLabel").on("click", onExprColLabelClick);
    }

    //function summarizeGeneExpr(metaToExpr, doLog) {
    //    let exprArr = metaToExpr[metaIdx];
    //    let nonZeroCount = 0;
    //    let sum = 0;
    //    for (let i=0; i < exprArr.length; i++) {
    //        let val = exprArr[i];
    //        if (val!==0)
    //            nonZeroCount++;
    //        if (doLog)
    //            sum += Math.log(val+1);
    //        else
    //            sum += val;
    //    }
    //    let cellCount = exprArr.length;
    //    let avg = 0;
    //    let nonZeroPercent = 0;
    //    if (cellCount!==0) {
    //        avg = sum / cellCount;
    //        nonZeroPercent = nonZeroCount / cellCount;
    //    }
    //    let o = {};
    //    o.avg = avg;
    //    o.nonZeroPerc = nonZeroPercent;
    //    o.cellCount = cellCount;
    //}

    function calcDotData(metaToExpr, doLog) {
        /* summarize gene expression to an array of rows [cellCount, nonZeroPercent, avgExpr], one per row */
        /* input is an array of small exprArrays, one array of expression values per meta value */
        /* returns object with o.dotRows of this array and o.avgMax and o.avgMin */
        let rows = [];
        let avgMax = -1000000;
        let avgMin = 1000000;
        if (metaToExpr.length===0) {
            avgMax = NaN;
            avgMin = Nan;
        }
        for (let metaIdx=0; metaIdx < metaToExpr.length; metaIdx++) {
            let exprArr = metaToExpr[metaIdx];
            let nonZeroCount = 0;
            let sum = 0;
            for (let i=0; i < exprArr.length; i++) {
                let val = exprArr[i];
                if (val!==0)
                    nonZeroCount++;
                if (doLog)
                    sum += Math.log(val+1);
                else
                    sum += val;
            }
            let cellCount = exprArr.length;
            let avg = 0;
            if (cellCount!==0) {
                avg = sum / cellCount;
            }

            rows.push( [cellCount, nonZeroCount, avg] );
            avgMax = Math.max(avgMax, avg);
            avgMin = Math.min(avgMin, avg);
        }

        return {"avgMax":avgMax, "avgMin":avgMin, "rows" : rows};
    }

    function geneExprOnProgress(ev) {
        if(DEBUG) console.log("expression"+ev);
        let domId = null;
        let prefix = "";
        if (ev.target && ev.target._url) {
            let url = ev.target._url;
            if (url.search("/metaFields/")!=-1) {
                prefix = "Annotation data: ";
                domId = "#progressBarMeta";
            }
            else {
                prefix = "Expression data: ";
                domId = "#progressBarExpr";
            }
        }

        var progressDiv = $( domId );
        let perc = Math.round(100*ev.loaded/ev.total);
        let sizeInMb = (ev.total/1000000).toFixed(2);
        let label = prefix+perc+" % (of "+sizeInMb+" MB)";
        progressDiv.progressbar( "value", perc);
        var progressLabel = progressDiv.children().first();
        progressLabel.text( label );
    }

    function exprDataUpdateMinMax(exprData) {
        /* pull out the minimum and maximum of the dotRows and update exprData.allAvgMin and exprData.allAvgMax*/
        let allAvgMax = -1000000;
        let allAvgMin = 1000000;

        if (exprData.geneIds.length===0) {
            allAvgMax = NaN;
            allAvgMin = NaN;
        }


        let geneExpr = exprData.rows;
        for (let metaGeneArr of geneExpr) {
            for (let geneData of metaGeneArr) {
                let avg = geneData[1];
                allAvgMax = Math.max(avg, allAvgMax);
                allAvgMin = Math.min(avg, allAvgMin);
            }
        }

        exprData.allAvgMax = allAvgMax;
        exprData.allAvgMin = allAvgMin;
    }

    function buildGeneAnnotMatrix(rawAnnots) {
        /* Build a geneAnnotMatrix from parsed annotation arrays.
         * rawAnnots is [geneIdx] = array of annotation strings, or null if no annotations.
         * Returns null if no annotations exist, otherwise returns an object like metaMatrix:
         *   { fieldNames, annotBins, annotLabels, palettes }
         */
        var fieldNames = db.conf.geneAnnotFields;
        if (!fieldNames || fieldNames.length === 0)
            return null;

        // check if any gene has annotations
        var hasAny = false;
        for (var i = 0; i < rawAnnots.length; i++) {
            if (rawAnnots[i]) { hasAny = true; break; }
        }
        if (!hasAny)
            return null;

        var fieldCount = fieldNames.length;

        // collect unique values per field and assign integer indices
        var valToIdxArr = []; // [fieldIdx] = { value -> index }
        var uniqueValsArr = []; // [fieldIdx] = [ value0, value1, ... ]
        for (var fi = 0; fi < fieldCount; fi++) {
            valToIdxArr.push({});
            uniqueValsArr.push([]);
        }

        for (var gi = 0; gi < rawAnnots.length; gi++) {
            var annots = rawAnnots[gi];
            for (var fi = 0; fi < fieldCount; fi++) {
                var val = (annots && annots[fi]) || "";
                if (!(val in valToIdxArr[fi])) {
                    valToIdxArr[fi][val] = uniqueValsArr[fi].length;
                    uniqueValsArr[fi].push(val);
                }
            }
        }

        // build annotBins and annotLabels: [geneIdx][fieldIdx]
        var annotBins = [];
        var annotLabels = [];
        for (var gi = 0; gi < rawAnnots.length; gi++) {
            var annots = rawAnnots[gi];
            var bins = [];
            var labels = [];
            for (var fi = 0; fi < fieldCount; fi++) {
                var val = (annots && annots[fi]) || "";
                bins.push(valToIdxArr[fi][val]);
                labels.push(val);
            }
            annotBins.push(bins);
            annotLabels.push(labels);
        }

        // generate a qualitative palette per field; use null color for empty strings
        var palettes = [];
        for (var fi = 0; fi < fieldCount; fi++) {
            var pal = makeColorPalette(cDefQualPalette, uniqueValsArr[fi].length);
            if ("" in valToIdxArr[fi])
                pal[valToIdxArr[fi][""]] = cNullColor;
            palettes.push(pal);
        }

        return { fieldNames: fieldNames, annotBins: annotBins, annotLabels: annotLabels, palettes: palettes };
    }

    function exprLoadFailed(onError, err) {
        /* a dot plot or heatmap load failed: tell the caller, or the user if the caller did not ask */
        if (onError)
            onError(err);
        else
            alert("Could not load the data: "+((err && err.message) ? err.message : err));
    }

    function tryGeneDataFromCache(geneId, exprData, cellMask) {
        /* Return a geneData object built from db.dotplotCache, in the exact shape
         * promiseGeneSplitByMeta resolves with -- or null if the cache cannot be used for this
         * request. The cache only covers the plain split field over all cells, computed once at
         * cbBuild time, so it is never used when: the cache hasn't loaded (yet), the field being
         * split on does not match what was cached, a perturbation filter is restricting the cells
         * (cellMask set -- the cached counts are for all cells), or the gene is not in the quick
         * genes panel that was cached. A subsplit needs no separate check: its row labels are
         * "primary :: subsplit" combinations that never appear as plain keys in the cache, so the
         * per-row lookup below naturally misses and falls back. */
        let cache = db.dotplotCache;
        if (!cache || !cache.genes || cellMask)
            return null;
        if (exprData.metaFieldName!==cache.clusterField)
            return null;
        let geneCache = cache.genes[geneId];
        if (!geneCache)
            return null;

        let dotRows = [];
        for (let i = 0; i < exprData.metaLabels.length; i++) {
            let row = geneCache.rows[exprData.metaLabels[i]];
            if (row===undefined)
                return null; // a current row has no cached value, do not risk a partial/wrong plot
            dotRows.push(row); // [cellCount, nonZeroCount, avg], same shape as a live-computed row
        }

        return {
            dotRows: dotRows,
            exprMin: 0, exprMax: 0, avgMin: 0, avgMax: 0, // set but never read downstream either way
            geneId: geneId,
            geneDesc: geneCache.desc
        };
    }

    function promiseGeneData(geneId, exprData, cellMask, metaArr, metaCount) {
        /* A promise for one gene's dot-plot geneData, trying the fastest source that applies: the
         * dotplotCache (quickGenes, no filter, plain split field), then the quantized plot matrix
         * (any gene, but only on datasets big enough that cbBuild wrote one, and only once its index
         * has loaded), falling back to the live full-precision computation otherwise. */
        let cached = tryGeneDataFromCache(geneId, exprData, cellMask);
        if (cached)
            return Promise.resolve(cached);

        if (!db.conf.hasPlotMatrix)
            return promiseGeneSplitByMeta(geneId, geneExprOnProgress, metaArr, metaCount, cellMask);

        return new Promise(function(resolve, reject) {
            loadPlotMatrixIndex(function(plotIndex) {
                if (plotIndex && plotIndex[geneId]) {
                    // the plot matrix is only a faster copy, so if reading it fails, use the full one
                    promiseGeneFromPlotMatrix(geneId, geneExprOnProgress, metaArr, metaCount, cellMask, plotIndex)
                        .then(resolve, function(err) {
                            console.warn("Could not read "+geneId+" from the plot matrix, using the full matrix:", err);
                            promiseGeneSplitByMeta(geneId, geneExprOnProgress, metaArr, metaCount, cellMask)
                                .then(resolve, reject);
                        });
                } else {
                    promiseGeneSplitByMeta(geneId, geneExprOnProgress, metaArr, metaCount, cellMask)
                        .then(resolve, reject);
                }
            });
        });
    }

    function exprDataLoadGenes(geneIds, exprData, onDone, cellMask, onError) {
        /* add a list of geneIds to the current exprData object and call onDone when done.
         * onError(err) is called if something could not be loaded. */
        let promises = [];
        let metaArr = exprData.metaData.arr;
        let metaCount = exprData.metaData.valCounts.length;

        for (let geneId of geneIds) {
            geneId = geneId.split("|")[0]; // internal genes sometimes can be in format ENSG-ID|geneSymbol
            if (exprData.geneIds.indexOf(geneId)===-1) {
                promises.push( promiseGeneData(geneId, exprData, cellMask, metaArr, metaCount) );
            } else
                alert("This gene is already on the plot");
        }

        // pull out necesssary data from exprData object
        let cellCounts = exprData.cellCounts;

        let rows = exprData.rows; // one row per meta data value (e.g. cell type)

        // first call -> make empty data rows
        if (exprData.syms.length===0) {
            for (let i=0; i<metaCount; i++)
                rows.push([]);
        }

        // reformat input gene expression "geneData" to an array of gene symbols, an array of meta values,
        // an array of cell counts (one per meta value) and
        // an array of [ [zeroPerc0, avg0], [zeroPerc1, avg1], ... ]
        Promise.all(promises).then( function(resArr) {
            let cellCountsDone = false; // we need to copy the cell counts only once, not for every gene again
            if (!exprData._rawAnnots)
                exprData._rawAnnots = [];

            for (let geneIdx = 0; geneIdx < resArr.length; geneIdx++) {
                let geneData = resArr[geneIdx];
                let geneDesc = geneData.geneDesc;

                // geneAnnots: geneDesc is a JSON array like ["symbol", "annot1", ...]
                if (geneDesc.charAt(0) === '[') {
                    let parsed = JSON.parse(geneDesc);
                    geneDesc = parsed[0];
                    exprData._rawAnnots.push(parsed.slice(1));
                } else {
                    exprData._rawAnnots.push(null);
                }

                exprData.syms.push( geneDesc );
                exprData.geneIds.push( geneData.geneId );

                let dotRows = geneData.dotRows;

                for (let rowIdx=0; rowIdx < dotRows.length; rowIdx++) {
                    let dotRow = geneData.dotRows[rowIdx];

                    let cellCount = dotRow[0];
                    let zeroPerc = dotRow[1];
                    let avg = dotRow[2];

                    rows[rowIdx].push( [zeroPerc, avg] ); // copy over zeroPerc and avg
                    if (!cellCountsDone) {
                        cellCounts.push( cellCount );
                    }
                }
                cellCountsDone = true;
            }

            // build geneAnnotMatrix from all collected annotations
            exprData.geneAnnotMatrix = buildGeneAnnotMatrix(exprData._rawAnnots);

            exprDataUpdateMinMax(exprData);
            onDone(exprData);
        }).catch( function(err) { exprLoadFailed(onError, err); });
    }

    function computeMetaMatrix(groupingMetaInfo, otherMetaInfos) {
        /* For each group and each enum field, find the mode (most common value) and its color.
         * Returns { fieldNames, metaBins, metaLabels, palettes } */
        var groupArr = groupingMetaInfo.arr;
        var numGroups = groupingMetaInfo.valCounts.length;
        var numCells = groupArr.length;

        var fieldNames = [];
        var metaBins = [];   // [groupIdx][fieldIdx] = value index (palette index)
        var metaLabels = []; // [groupIdx][fieldIdx] = label string
        var palettes = [];   // [fieldIdx] = array of hex colors

        for (var g = 0; g < numGroups; g++) {
            metaBins.push([]);
            metaLabels.push([]);
        }

        for (var fi = 0; fi < otherMetaInfos.length; fi++) {
            var metaInfo = otherMetaInfos[fi];
            fieldNames.push(metaInfo.label || metaInfo.name);

            var numValues = metaInfo.valCounts.length;
            var fieldArr = metaInfo.arr;
            var colors = getFieldColors(metaInfo);
            palettes.push(colors);

            var counts = [];
            for (var g = 0; g < numGroups; g++)
                counts.push(new Uint32Array(numValues));

            for (var c = 0; c < numCells; c++)
                counts[groupArr[c]][fieldArr[c]]++;

            for (var g = 0; g < numGroups; g++) {
                var bestVal = 0;
                var bestCount = 0;
                for (var v = 0; v < numValues; v++) {
                    if (counts[g][v] > bestCount) {
                        bestCount = counts[g][v];
                        bestVal = v;
                    }
                }
                metaBins[g].push(bestVal);
                metaLabels[g].push(metaInfo.valCounts[bestVal][0]);
            }
        }

        return { fieldNames: fieldNames, metaBins: metaBins, metaLabels: metaLabels, palettes: palettes };
    }

    function loadGroupedExprData(exprData, geneIds, metaName, subsplitName, onGenesDone, perturbFilter, onError) {
        /* load geneIds into exprData object, load expr data and summarize (average) by meta field.
         * subsplitName: optional second meta field to cross with metaName (null = no subsplit).
         * perturbFilter: optional {name, valueIdx} to restrict cells by perturbation value.
         * onError(err): optional, called if something could not be loaded. Default is an alert. */

        if (exprData===null) {
            exprData = {};
            exprData.metaData = {};
            exprData.metaLabels = [];
            exprData.syms = [];
            exprData.rows = [];
            exprData.cellCounts = [];
            exprData.geneIds = [];
            exprData.allAvgMax = NaN;
            exprData.allAvgMin = NaN;
        }

        // load grouping field + (optional) subsplit field + all other enum fields in parallel
        var allFields = db.getMetaFields();
        var metaPromises = [promiseMeta(metaName, geneExprOnProgress)];
        if (subsplitName) {
            metaPromises.push(promiseMeta(subsplitName, geneExprOnProgress));
        }
        var enumFieldIndices = [];
        var perturbPromiseIdx = -1;

        for (var i = 0; i < allFields.length; i++) {
            var field = allFields[i];
            if (field.type !== "enum" || field.name === metaName || field.name === subsplitName)
                continue;
            var isPerturb = perturbFilter && field.name === perturbFilter.name;
            if (field.valCounts && field.valCounts.length > 50) {
                // high-cardinality field: skip for metaMatrix color bars, only load if needed for mask
                if (isPerturb) {
                    metaPromises.push(promiseMeta(field.name, geneExprOnProgress));
                    perturbPromiseIdx = metaPromises.length - 1;
                }
                continue;
            }
            metaPromises.push(promiseMeta(field.name, geneExprOnProgress));
            enumFieldIndices.push(metaPromises.length - 1);
            if (isPerturb)
                perturbPromiseIdx = metaPromises.length - 1;
        }

        // fallback: if perturbFilter field wasn't reached above (same as metaName/subsplitName)
        if (perturbFilter && perturbPromiseIdx === -1) {
            if (perturbFilter.name === metaName)
                perturbPromiseIdx = 0;
            else if (subsplitName && perturbFilter.name === subsplitName)
                perturbPromiseIdx = 1;
            else {
                metaPromises.push(promiseMeta(perturbFilter.name, geneExprOnProgress));
                perturbPromiseIdx = metaPromises.length - 1;
            }
        }

        Promise.all(metaPromises).then( function (resArr) {
            exprStatusThen("progressBarMeta", "Summarizing annotations...", function() { onMetaLoaded(resArr); },
                function(err) { exprLoadFailed(onError, err); });
        }).catch( function(err) { exprLoadFailed(onError, err); });

        function onMetaLoaded(resArr) {
            var primaryMetaInfo = resArr[0];
            exprData._primaryLabels = primaryMetaInfo.ui.shortLabels;
            // header for the row-label column, e.g. "Cell Type" -- the gene columns are
            // labeled with their symbol, but nothing said what the rows are
            exprData.metaFieldLabel = primaryMetaInfo.label || metaName;
            // raw field name (not the display label), to match against db.dotplotCache.clusterField
            exprData.metaFieldName = metaName;

            if (subsplitName) {
                var subsplitMetaInfo = resArr[1];
                // row labels below combine "primary :: subsplit" (see combinedLabels below), so the
                // header over them needs to say the same, or it only describes half of each row
                exprData.metaFieldLabel = exprData.metaFieldLabel + " :: " + (subsplitMetaInfo.label || subsplitName);
                var primaryCount = primaryMetaInfo.valCounts.length;
                var subsplitCount = subsplitMetaInfo.valCounts.length;
                var numCells = primaryMetaInfo.arr.length;
                var combinedArr = new Int32Array(numCells);
                var comboCounts = new Uint32Array(primaryCount * subsplitCount);
                for (var c = 0; c < numCells; c++) {
                    var combo = primaryMetaInfo.arr[c] * subsplitCount + subsplitMetaInfo.arr[c];
                    combinedArr[c] = combo;
                    comboCounts[combo]++;
                }
                // most combinations of two fields have no cells at all (e.g. a midbrain cell type in a
                // pallium neighborhood), so only make rows for the ones that do, and renumber the cells
                var comboToRow = new Int32Array(primaryCount * subsplitCount).fill(-1);
                var primaryLabels = primaryMetaInfo.ui.shortLabels;
                var subsplitLabels = subsplitMetaInfo.ui.shortLabels;
                var combinedLabels = [];
                var combinedValCounts = [];
                var rowPrimaryIdx = [];  // for the split/subsplit filters, see buildExprDotplotFiltered
                var rowSubsplitIdx = [];
                for (var pi = 0; pi < primaryCount; pi++) {
                    for (var si = 0; si < subsplitCount; si++) {
                        var comboIdx = pi * subsplitCount + si;
                        if (comboCounts[comboIdx]===0)
                            continue;
                        comboToRow[comboIdx] = combinedLabels.length;
                        var lbl = primaryLabels[pi] + " :: " + subsplitLabels[si];
                        combinedLabels.push(lbl);
                        combinedValCounts.push([lbl, comboCounts[comboIdx]]);
                        rowPrimaryIdx.push(pi);
                        rowSubsplitIdx.push(si);
                    }
                }
                for (var c = 0; c < numCells; c++)
                    combinedArr[c] = comboToRow[combinedArr[c]];
                exprData.metaData = {
                    arr: combinedArr,
                    ui: { shortLabels: combinedLabels },
                    valCounts: combinedValCounts
                };
                exprData.metaLabels = combinedLabels;
                exprData._subsplitLabels = subsplitLabels;
                exprData._rowPrimaryIdx = rowPrimaryIdx;
                exprData._rowSubsplitIdx = rowSubsplitIdx;
            } else {
                exprData.metaData = primaryMetaInfo;
                exprData.metaLabels = primaryMetaInfo.ui.shortLabels;
                exprData._subsplitLabels = null;
                exprData._rowPrimaryIdx = null;
                exprData._rowSubsplitIdx = null;
            }

            var otherMetaInfos = [];
            for (var i = 0; i < enumFieldIndices.length; i++)
                otherMetaInfos.push(resArr[enumFieldIndices[i]]);

            if (otherMetaInfos.length > 0)
                exprData.metaMatrix = computeMetaMatrix(exprData.metaData, otherMetaInfos);
            else
                exprData.metaMatrix = null;

            // build cell mask for perturbation filtering
            var cellMask = null;
            if (perturbFilter && perturbPromiseIdx >= 0) {
                var perturbMetaInfo = resArr[perturbPromiseIdx];
                var perturbArr = perturbMetaInfo.arr;
                var numCells = perturbArr.length;
                cellMask = new Uint8Array(numCells);
                for (var c = 0; c < numCells; c++) {
                    cellMask[c] = (perturbArr[c] === perturbFilter.valueIdx) ? 1 : 0;
                }
            }
            // for the hover box, so it says which cells the numbers are about
            exprData.perturbLabel = (cellMask===null) ? null : perturbMetaInfo.valCounts[perturbFilter.valueIdx][0];

            $("#progressBarMeta").children().first().text("Annotations summarized");
            exprDataLoadGenes(geneIds, exprData, onGenesDone, cellMask, onError);
        }
    }

    // Dot plot loading state. A load takes seconds on big datasets and the user can change the split,
    // subsplit, perturbation or genes meanwhile, so db.exprData is not a reliable source for the gene
    // list (it is null during a full reload), and an older load can finish after a newer one.
    var gExprGeneIds = [];   // the genes the dot plot should show, as of the latest request
    var gExprLoadId = 0;     // incremented for every load: only the result of the latest one is drawn
    var gExprLoading = false;

    function exprPlotGeneIds() {
        /* return a copy of the gene IDs that the dot plot shows or is loading */
        return gExprGeneIds.slice();
    }

    function exprLoadCancel() {
        /* forget any running dot plot load, its result will not be drawn */
        gExprLoadId++;
        gExprLoading = false;
    }

    function exprSetBusy(isBusy) {
        /* grey out the dot plot controls while a load is running, so the user cannot start another one */
        let header = getById("tpExprViewHeader");
        if (!header)
            return;
        header.inert = isBusy; // no clicks and no keyboard focus
        header.classList.toggle("tpExprBusy", isBusy);
    }

    function exprStatusThen(barId, text, func, onError) {
        /* show text on a dot plot progress bar, then run func. The calculations are synchronous and
         * block the page, so give the browser one frame to draw the text before starting them.
         * func runs outside of any promise chain, so its exceptions go to onError, if given. */
        let barEl = $("#"+barId);
        if (barEl.length!==0) {
            barEl.progressbar("value", 100);
            barEl.children().first().text(text);
        }
        requestAnimationFrame(function() { setTimeout(function() {
            try {
                func();
            } catch (err) {
                if (!onError)
                    throw err;
                onError(err);
            }
        }, 0); });
    }

    function showExprLoadError(err, onRetry) {
        /* a dot plot load failed: say why, unlock the controls and offer to try again */
        console.error("dot plot load failed:", err);
        let msg = (err && err.message) ? err.message : String(err);
        let plotEl = getById("tpExprViewPlot");
        if (plotEl) {
            let htmls = [];
            htmls.push("<div id='tpExprLoadError' style='padding:10px; max-width:700px'>");
            htmls.push("<p><b>The data for the dot plot could not be loaded.</b></p>");
            htmls.push("<p>This usually means that the network connection was interrupted, for example when "+
                "the computer switched to another Wi-Fi network, or that the web server had a temporary problem. "+
                "Please check your connection and try again.</p>");
            htmls.push("<p id='tpExprLoadErrorDetails'></p>");
            htmls.push("<button id='tpExprLoadRetry'>Try again</button>");
            htmls.push("</div>");
            plotEl.innerHTML = htmls.join("");
            $("#tpExprLoadErrorDetails").text("Details: "+msg);
            $("#tpExprLoadRetry").click(onRetry);
        }
        gExprLoading = false;
        exprSetBusy(false);
    }

    function buildGeneExprPlotsAddGenes(geneIds, metaName, plotType) {
        /* build the plots for the gene expression viewer */
        // get meta field from function call or dropdown
        if (metaName===null) {
            let metaIdx = document.getElementById("tpGeneExprMetaCombo").value.split("_")[1]; // e.g. tpMetaVal_1
            metaName = db.conf.metaFields[metaIdx].name;
        } else {
            let metaIdx = db.findMetaInfo(metaName).index
            chosenSetValue("tpGeneExprMetaCombo", "tpMetaVal_"+metaIdx);
        }

        // genes from the URL or the quick genes can be missing from the matrix, e.g. NKX2-1 when the
        // dataset calls it NKX2.1. Leave those out, or the whole dot plot fails to load.
        if (geneIds!==null && !db.peakOffsets) {
            let missing = geneIds.filter(function(g) { return db.findGenesExact(g.split("|")[0]).length===0; });
            if (missing.length > 0) {
                geneIds = geneIds.filter(function(g) { return missing.indexOf(g)===-1; });
                alert("Not in this dataset, so left out of the dot plot: "+missing.join(", "));
                if (geneIds.length===0) {
                    if (exprPlotGeneIds().length > 0)
                        return; // nothing to add
                    geneIds = [db.getRandomLocus()]; // the plot needs at least one gene
                }
            }
        }

        if (geneIds===null) { // metaName was changed = re-calc the expr object
            geneIds = exprPlotGeneIds();
            db.exprData = null;
        } else if (gExprLoading) {
            // genes added while another load is running: that load's exprData object will be
            // discarded, so reload everything, with the new genes added to the requested ones
            let allGeneIds = exprPlotGeneIds();
            for (let geneId of geneIds)
                if (allGeneIds.indexOf(geneId)===-1)
                    allGeneIds.push(geneId);
            geneIds = allGeneIds;
            db.exprData = null;
        }

        // remember which genes we want, and that only the result of this load counts
        if (db.exprData===null)
            gExprGeneIds = geneIds.slice();
        else
            for (let geneId of geneIds)
                if (gExprGeneIds.indexOf(geneId)===-1)
                    gExprGeneIds.push(geneId);
        gExprLoadId++;
        let loadId = gExprLoadId;
        gExprLoading = true;
        exprSetBusy(true);

        if (geneIds.length>0)
            selectizeSetValue("tpGeneExprGeneCombo", geneIds[0].split("|")[0]);

        // read subsplit name (null if "Show all" is selected)
        var subsplitName = null;
        var subsplitCombo = document.getElementById("tpGeneExprSubsplitCombo");
        if (subsplitCombo && subsplitCombo.value && subsplitCombo.value !== "tpMetaVal_none") {
            var ssIdx = subsplitCombo.value.split("_")[1];
            subsplitName = db.conf.metaFields[ssIdx].name;
        }

        // read perturbation filter (null if "All cells" is selected)
        var perturbFilter = null;
        if (db.conf.perturbationField) {
            var perturbCombo = document.getElementById("tpExprPerturbCombo");
            if (perturbCombo && perturbCombo.value && perturbCombo.value !== "tpPerturb_none") {
                var perturbValueIdx = parseInt(perturbCombo.value.split("_")[1]);
                perturbFilter = {name: db.conf.perturbationField, valueIdx: perturbValueIdx};
            }
        }

        function buildProgressBar(domId) {
            var progressDiv = $( "#"+domId );
            var progressLabel = progressDiv.children().first();
            progressDiv.progressbar({
              value: false,
              complete: function() {
                progressLabel.text( "Creating plot..." );
              }
            });
        }

        let exprContent = getById("tpExprViewPlot");
        exprContent.innerHTML =
            '<div id="progressBarExpr" style="width:500px"><div class="progress-label">Loading expression values...</div></div><br>'+
            '<div id="progressBarMeta" style="width:500px"><div class="progress-label">Loading annotation labels...</div></div>';

        buildProgressBar('progressBarExpr');
        buildProgressBar('progressBarMeta');

        function onExprDataDone (exprData) {
            /* done loading expression data, now do the plotting */
            if (loadId!==gExprLoadId) // the user changed something meanwhile, a newer load is running
                return;
            exprStatusThen("progressBarExpr", "Drawing the plot...", function() { drawExprData(exprData); },
                onExprLoadError);
        }

        function onExprLoadError(err) {
            if (loadId!==gExprLoadId) // an older load, already replaced or cancelled
                return;
            // the exprData object may be half-filled, so the next load starts from scratch
            db.exprData = null;
            // "try again" reloads the requested genes with the current split, subsplit and perturbation
            showExprLoadError(err, function() { buildGeneExprPlotsAddGenes(null, null); });
        }

        function drawExprData(exprData) {
            if (loadId!==gExprLoadId) // the view was closed meanwhile
                return;
            gExprLoading = false;
            gExprGeneIds = exprData.geneIds.slice();
            // populate split filter panel
            var splitBtn = getById("tpExprSplitFilterBtn");
            var splitPanel = getById("tpExprSplitFilterPanel");
            var splitLabel = getById("tpExprSplitFilterLabel");
            if (splitBtn && splitPanel) {
                splitPanel.style.display = 'none'; // ensure closed before populating
                populateExprFilterPanel("tpExprSplitFilterPanel", "tpExprSplitFilterBtn", exprData._primaryLabels || exprData.metaLabels);
                splitBtn.style.display = '';
                if (splitLabel)
                    splitLabel.style.display = '';
            }
            // populate subsplit filter panel
            var ssBtn = getById("tpExprSubsplitFilterBtn");
            var ssPanel = getById("tpExprSubsplitFilterPanel");
            var ssLabel = getById("tpExprSubsplitFilterLabel");
            if (ssBtn && ssPanel) {
                if (exprData._subsplitLabels) {
                    ssPanel.style.display = 'none';
                    populateExprFilterPanel("tpExprSubsplitFilterPanel", "tpExprSubsplitFilterBtn", exprData._subsplitLabels);
                    ssBtn.style.display = '';
                    if (ssLabel)
                        ssLabel.style.display = '';
                } else {
                    ssBtn.style.display = 'none';
                    ssPanel.innerHTML = '';
                    if (ssLabel)
                        ssLabel.style.display = 'none';
                }
            }
            buildExprDotplotFiltered("tpExprViewPlot", exprData);
            db.exprData = exprData;
            // save into URL
            let allGeneIdStr = exprData.geneIds.join(" ");
            let urlOpts = { "exprGene" : allGeneIdStr, "exprMeta" : metaName };
            changeUrl(urlOpts);
            exprSetBusy(false);
        };

        loadGroupedExprData(db.exprData, geneIds, metaName, subsplitName, onExprDataDone, perturbFilter, onExprLoadError);

        //Promise.all([promiseGeneSplitByMeta(geneId, geneExprOnProgress), promiseMeta(metaName, geneExprOnProgress)]).then( function(resArr) {
        //    //if(DEBUG) console.log("promises are all loaded", resArr);
        //    $( '#progressBarMeta').progressbar( "value", 100); // make sure that the progress bars show "complete"
        //    $( '#progressBarExpr').progressbar( "value", 100);

        //    let geneData = resArr[0];
        //    let exprArr = geneData.exprArr;

        //    let metaData = resArr[1];
        //    let shortLabels = metaData.ui.shortLabels;
        //    let metaArr = metaData.arr;

        //    let oldMetaArr = metaArr;

        //    var metaCountSize = metaData.valCounts.length;

        //    let res = splitExprByMeta(metaArr, metaCountSize, exprArr);
        //    let metaToExpr = res[0];
        //    let exprMin = res[1];
        //    let exprMax = res[2];

        //    //getById("tpGeneExprYLimit").value = exprMax;
        //    //if (forceExprMaxNum)
        //        //exprMax = forceExprMaxNum;

        //    if (plotType==="violin") {
        //        buildExprViolins("tpExprViewPlot", metaToExpr, metaData.ui.shortLabels, exprMax);
        //    } else if (plotType==="barchart") {
        //        buildExprBarcharts("tpExprViewPlot", metaToExpr, metaData.ui.shortLabels, exprMin, exprMax);
        //    } else {
        //        let dotData = calcDotData(metaToExpr, false);
        //        buildExprDotplot("tpExprViewPlot", geneSym, dotData, shortLabels, exprMin, exprMax);
        //    }
        //});
    }

    function closeExprView() {
    /* close the expression viewer dialog window, remove the key handler, destroy the chart objects */
        if (!renderer.readyToDraw())
            loadAndRenderData(); // note that if 'exprGene' set on initial load, loadAndRenderData() was not run, so do this now.
        changeUrl({"exprGene":null, "exprMeta":null});
        getById("tpExprView").remove();
        window.violinCharts = [];
        window.removeEventListener("keyup", onEscapeCloseExprView);
        db.exprData = null;
        exprLoadCancel(); // a load still running must not draw into the removed window
        gExprGeneIds = [];
    }

    function onEscapeCloseExprView(e) {
        if(e.keyCode == 27) closeExprView(); 
    }

    var SUBSPLIT_MAX_VALUES = 20; // fields with more distinct values than this are hidden from the
        // subsplit dropdown: the dot plot shows one row per (primary field value x subsplit value)
        // pair, so a high-cardinality subsplit field (e.g. per-sample/per-mouse IDs) multiplies out
        // into an unusable, often mostly-empty wall of rows

    function buildMetaFieldComboWithNone(htmls, idOuter, id, optStr) {
        /* like buildMetaFieldCombo but adds a "Show all" (no subsplit) option at top. Fields with
         * more than SUBSPLIT_MAX_VALUES distinct values are left out -- see its comment. */
        var metaFieldInfo = db.getMetaFields();
        htmls.push('<div id="'+idOuter+'" style="padding-left:2px; display:inline">');
        var entries = [["tpMetaVal_none", "Show all"]];
        for (var i = 1; i < metaFieldInfo.length; i++) {
            var field = metaFieldInfo[i];
            var isNumeric = (field.type==="int" || field.type==="float");
            if (optStr==="noNums" && isNumeric) continue;
            if (field.valCounts && field.valCounts.length > SUBSPLIT_MAX_VALUES) continue;
            entries.push(["tpMetaVal_"+i, field.label]);
        }
        buildComboBox(htmls, id, entries, 0, "Show all", 50);
        htmls.push('</div>');
    }

    function populateExprFilterPanel(panelId, btnId, labels) {
        /* fill a filter dropdown panel with checkboxes for each label */
        var panel = getById(panelId);
        if (!panel) return;
        var htmls = [];
        htmls.push('<div class="tpExprFilterAll"><label><input type="checkbox" id="'+panelId+'SelectAll" checked> Select all</label></div>');
        for (var i = 0; i < labels.length; i++) {
            htmls.push('<div class="tpExprFilterItem"><label><input type="checkbox" class="tpExprFilterCheck" data-panel="'+panelId+'" data-idx="'+i+'" checked> '+labels[i]+'</label></div>');
        }
        panel.innerHTML = htmls.join("");
        updateExprFilterBtnText(panelId, btnId, labels.length);

        getById(panelId+'SelectAll').addEventListener('change', function() {
            var checked = this.checked;
            var boxes = panel.querySelectorAll('.tpExprFilterCheck');
            boxes.forEach(function(b) { b.checked = checked; });
            updateExprFilterBtnText(panelId, btnId, labels.length);
            onExprFilterChange();
        });
        panel.querySelectorAll('.tpExprFilterCheck').forEach(function(box) {
            box.addEventListener('change', function() {
                var total = labels.length;
                var checkedCount = panel.querySelectorAll('.tpExprFilterCheck:checked').length;
                getById(panelId+'SelectAll').checked = (checkedCount === total);
                updateExprFilterBtnText(panelId, btnId, total);
                onExprFilterChange();
            });
        });
    }

    function updateExprFilterBtnText(panelId, btnId, total) {
        /* update filter button text to show "All ▾" or "N/M ▾" */
        var btn = getById(btnId);
        if (!btn) return;
        var panel = getById(panelId);
        var checked = panel ? panel.querySelectorAll('.tpExprFilterCheck:checked').length : total;
        btn.textContent = (checked === total) ? 'All ▾' : checked+'/'+total+' ▾';
    }

    function getExprFilterIndices(panelId) {
        /* return array of checked indices, or null if all are checked */
        var panel = getById(panelId);
        if (!panel) return null;
        var all = panel.querySelectorAll('.tpExprFilterCheck');
        var checked = panel.querySelectorAll('.tpExprFilterCheck:checked');
        if (all.length === 0 || all.length === checked.length) return null;
        var indices = [];
        checked.forEach(function(b) { indices.push(parseInt(b.getAttribute('data-idx'))); });
        return indices;
    }

    function onExprFilterChange() {
        /* called when any filter checkbox changes — re-render with current filters */
        if (!db.exprData) return;
        buildExprDotplotFiltered("tpExprViewPlot", db.exprData);
    }

    function buildExprDotplotFiltered(parentDomId, exprData) {
        /* render the dot plot applying the current split/subsplit filter selections */
        var splitFilter = getExprFilterIndices("tpExprSplitFilterPanel");
        var subsplitFilter = getExprFilterIndices("tpExprSubsplitFilterPanel");
        if (splitFilter === null && subsplitFilter === null) {
            buildExprDotplot(parentDomId, exprData);
            return;
        }
        var filteredData = {};
        Object.assign(filteredData, exprData);
        filteredData.metaLabels = [];
        filteredData.rows = [];
        filteredData.cellCounts = [];
        filteredData.cellTotal = exprData.cellCounts.reduce(function(a, b) { return a+b; }, 0);
        for (var rowIdx = 0; rowIdx < exprData.metaLabels.length; rowIdx++) {
            var include = true;
            if (exprData._rowPrimaryIdx) {
                // subsplit: only the combinations that have cells are rows, so look up which they are
                var primaryIdx = exprData._rowPrimaryIdx[rowIdx];
                var ssIdx = exprData._rowSubsplitIdx[rowIdx];
                if (splitFilter !== null && splitFilter.indexOf(primaryIdx) === -1) include = false;
                if (subsplitFilter !== null && subsplitFilter.indexOf(ssIdx) === -1) include = false;
            } else {
                if (splitFilter !== null && splitFilter.indexOf(rowIdx) === -1) include = false;
            }
            if (include) {
                filteredData.metaLabels.push(exprData.metaLabels[rowIdx]);
                filteredData.rows.push(exprData.rows[rowIdx]);
                filteredData.cellCounts.push(exprData.cellCounts[rowIdx]);
            }
        }
        buildExprDotplot(parentDomId, filteredData);
    }

    function onExprExportSvgClick() {
        /* save the currently drawn dot plot as a standalone SVG file */
        let svgEl = document.getElementById("tpExprDotPlot");
        if (!svgEl) {
            alert("No dot plot to export yet.");
            return;
        }
        let svgText = new XMLSerializer().serializeToString(svgEl);
        if (svgText.indexOf("xmlns=")===-1)
            svgText = svgText.replace("<svg", "<svg xmlns='http://www.w3.org/2000/svg'");
        let blob = new Blob([svgText], {type: "image/svg+xml"});
        let dsName = (db.conf.shortLabel || db.name || "dataset").replace(/[^A-Za-z0-9._-]+/g, "_");
        window.saveAs(blob, "dotplot_"+dsName+".svg");
    }

    function onExprExportTsvClick() {
        /* save the average-expression and percent-expressed values behind the dot plot as a TSV,
         * one row per (cluster, gene) pair. Same numbers the circles are drawn from. */
        let exprData = db.exprData;
        if (!exprData || !exprData.rows || exprData.rows.length===0) {
            alert("No dot plot data to export yet.");
            return;
        }
        let rowLabel = (exprData.metaFieldLabel || "Cluster").replace(/_/g, " ");
        let lines = [[sheetText(rowLabel), "Cell count", "Gene", "Percent expressed", "Avg expression"].join("\t")];
        for (let rowIdx=0; rowIdx < exprData.rows.length; rowIdx++) {
            let label = exprData.metaLabels[rowIdx];
            let cellCount = exprData.cellCounts[rowIdx];
            let row = exprData.rows[rowIdx];
            for (let colIdx=0; colIdx < row.length; colIdx++) {
                let sym = exprData.syms[colIdx];
                let nonZeroCount = row[colIdx][0];
                let avg = row[colIdx][1];
                let pct = (cellCount!==0) ? (100*nonZeroCount/cellCount) : 0;
                lines.push([sheetText(label), cellCount, sheetText(sym), pct.toFixed(2), avg.toFixed(4)].join("\t"));
            }
        }
        let blob = new Blob([lines.join("\n")], {type: "text/tab-separated-values"});
        let dsName = (db.conf.shortLabel || db.name || "dataset").replace(/[^A-Za-z0-9._-]+/g, "_");
        window.saveAs(blob, "dotplot_"+dsName+".tsv");
    }

    function buildExprViewWindow() {
        /* build the expression viewer dialog box */
        if (db.conf.atacSearch) {
            alert("This is an ATAC-Seq dataset. Creating dot/violin/barchart gene plots from ATAC-Seq peak data "+
                    "is not obvious, as the Cell Browser does not know how to associate peaks to genes. "+
                    "Therefore this feature has been disabled. If you have suggestions or feedback about this choice, please "+
                    " do not hesitate to contact us at cells@ucsc.edu");
            return;
        }

        // the plots split the cells by a cell annotation. If the cells are colored by a number and the
        // dataset's default color field is a number, too (e.g. a zonation score), there is nothing to fall
        // back to below, so say so, like for ATAC, instead of opening a window that cannot work
        let splitInfo = db.findMetaInfo(getVar("exprMeta", getActiveColorField()));
        let defColorInfo = db.findMetaInfo(db.getDefaultColorField());
        if ((!splitInfo || splitInfo.type!=="enum") && (!defColorInfo || defColorInfo.type!=="enum")) {
            let enumLabels = db.conf.metaFields.filter(function(f) { return f.type==="enum"; })
                .map(function(f) { return '"'+(f.label || f.name)+'"'; });
            // when a gene is shown, getActiveColorField() still returns the default field, so don't name it
            let colorNote = "";
            if (getVar("gene")===undefined && splitInfo)
                colorNote = "The cells are now colored by \""+(splitInfo.label || splitInfo.name)+"\", which is a number. ";
            if (enumLabels.length===0)
                alert("Gene expression plots split the cells by a cell annotation, like a cluster or cell type. "+
                    "This dataset has no such annotation, so these plots are not available here.");
            else
                alert("Gene expression plots split the cells by a cell annotation, like a cluster or cell type. "+
                    colorNote+
                    "Please color the cells by "+enumLabels.join(", ")+" first, then click 'Gene Expression Plots' again.");
            return;
        }

        if (db.exprData===undefined)
            db.exprData = null; // mark the object to be initialized on first start

        // kick off the dot plot cache fetch now, in parallel with everything else below. It is tiny
        // (KBs, not the multi-MB per-gene downloads it replaces) so by the time genes are actually
        // requested it has usually already arrived. If it hasn't, db.dotplotCache is still undefined
        // and every gene just falls back to the live per-cell computation, same as a dataset with no
        // cache at all -- there is no race condition to worry about here.
        if (db.conf.dotplotCache && db.dotplotCache===undefined) {
            db.dotplotCache = null; // mark "fetch in progress", so we only ever fetch once
            $.ajax({url: cbUtil.joinPaths([db.url, db.conf.dotplotCache]), dataType: "json", cache: true})
                .done(function(data) { db.dotplotCache = data; })
                .fail(function() { debug("Could not load dot plot cache "+db.conf.dotplotCache); });
        }

        var htmls = [];
        htmls.push("<div id='tpExprView'>");

        htmls.push("<div id='tpExprViewTitle'>");
        htmls.push("<b>Dot Plots</b>");
        htmls.push("<span id='tpCloseButton' class='ui-button-icon ui-icon ui-icon-closethick' style='float:right'></span>");
        htmls.push("</div>"); //tpExprViewTitle

        htmls.push('<div id="tpExprViewContent">');

        htmls.push("<div style='display:flex; justify-content:space-between; align-items:center; padding: 6px 10px 6px 6px'>");
        htmls.push('<div class="link" id="tpBackToCb">&#8592; Back to Cell Browser</div>');
        htmls.push("<div id='tpExprExportRow'>");
        htmls.push("<button id='tpExprExportSvg' title='Save the dot plot as a vector image'>Export SVG</button>");
        htmls.push("<button id='tpExprExportTsv' title='Save the average expression and percent-expressed values behind the dot plot' style='margin-left:6px'>Export TSV</button>");
        htmls.push("</div>"); // tpExprExportRow
        htmls.push("</div>"); // back-to-cb + export row

        htmls.push("<div id='tpExprViewHeader'>");

        // Row 0: perturbation filter (only shown for perturbation datasets)
        if (db.conf.perturbationField) {
            htmls.push("<div class='tpExprHeaderRow' id='tpExprPerturbRow'>");
            htmls.push('<label for="tpExprPerturbCombo">Filter by perturbation</label>');
            htmls.push('<select id="tpExprPerturbCombo" placeholder="All cells"></select>');
            htmls.push('<span id="tpExprPerturbCount" style="font-size:14px;color:#555;margin-left:6px"></span>');
            htmls.push("</div>"); // tpExprHeaderRow row0
        }

        // Row 1: gene combo + add multiple genes
        htmls.push("<div class='tpExprHeaderRow'>");
        htmls.push('<label id="tpGeneExprLabel" for="tpGeneExprGeneCombo">Show expression of </label>');
        htmls.push('<select style="width:250px" id="tpGeneExprGeneCombo" placeholder="Gene" class="tpCombo"></select>');
        htmls.push('<button id="tpGeneExprAddMulti" style="padding-left: 15px; padding-right: 15px; padding-bottom: 5px; padding-top: 5px; margin-left: 6px">Add multiple genes</button>');
        htmls.push("</div>"); // tpExprHeaderRow row1

        // try to use the current color field, but you cannot split on a number, so fall back to the default color field
        let metaName = getActiveColorField();
        metaName = getVar("exprMeta", metaName);

        var fieldInfo = db.findMetaInfo(metaName);
        if (fieldInfo.type!=="enum") {
            metaName = db.getDefaultColorField();
            changeUrl({"exprMeta":metaName});
            fieldInfo = db.findMetaInfo(metaName);
            if (fieldInfo.type!=="enum") {
                alert("The default color field is a numerical field, select a non-numerical categorical field instead. Also, contact us.");
            }
        }

        // Row 2: split by + filter
        htmls.push("<div class='tpExprHeaderRow'>");
        htmls.push('<label id="tpGeneExprMetaLabel" for="tpGeneExprMetaCombo">Split by cell annotation</label>');
        buildMetaFieldCombo(htmls, "tpGeneExprMetaComboBox", "tpGeneExprMetaCombo", 0, metaName, "noNums");
        htmlAddInfoIcon(htmls, "Expression data can only be split by categorical fields. Numerical fields are not shown here.");
        htmls.push("<label class='tpExprFilterLabel' id='tpExprSplitFilterLabel' for='tpExprSplitFilterBtn' style='display:none'>Filter by</label>");
        htmls.push("<div class='tpExprFilterWrap'>");
        htmls.push("<button class='tpExprFilterBtn' id='tpExprSplitFilterBtn' style='display:none'>All &#9662;</button>");
        htmls.push("<div class='tpExprFilterPanel' id='tpExprSplitFilterPanel' style='display:none'></div>");
        htmls.push("</div>"); // tpExprFilterWrap
        htmls.push("</div>"); // tpExprHeaderRow row2

        // Row 3: subsplit by + filter
        htmls.push("<div class='tpExprHeaderRow'>");
        htmls.push('<label id="tpGeneExprSubsplitLabel">Subsplit by</label>');
        buildMetaFieldComboWithNone(htmls, "tpGeneExprSubsplitComboBox", "tpGeneExprSubsplitCombo", "noNums");
        htmlAddInfoIcon(htmls, "Fields with more than "+SUBSPLIT_MAX_VALUES+" values are not shown here: each row "+
            "in the plot is one combination of the split field and the subsplit field, so a high-value-count "+
            "field like a per-sample or per-mouse ID would multiply into an unusably long list of mostly-empty rows.");
        htmls.push("<label class='tpExprFilterLabel' id='tpExprSubsplitFilterLabel' for='tpExprSubsplitFilterBtn' style='display:none'>Filter by</label>");
        htmls.push("<div class='tpExprFilterWrap'>");
        htmls.push("<button class='tpExprFilterBtn' id='tpExprSubsplitFilterBtn' style='display:none'>All &#9662;</button>");
        htmls.push("<div class='tpExprFilterPanel' id='tpExprSubsplitFilterPanel' style='display:none'></div>");
        htmls.push("</div>"); // tpExprFilterWrap
        htmls.push("</div>"); // tpExprHeaderRow row3

        htmls.push("</div>"); //tpExprViewHeader

        htmls.push('<div id="tpExprViewPlot"></div>'); // empty div, will be filled later

        htmls.push("</div>"); //tpExprViewContent
        htmls.push("</div>"); //tpExprView

        $(document.body).append(htmls.join(""));
        hideTooltip();
        window.addEventListener("keyup", onEscapeCloseExprView);

        activateGeneCombo("tpGeneExprGeneCombo", onGeneExprGeneComboChange);

        activateComboboxFixedWidth("tpGeneExprMetaCombo");
        activateComboboxFixedWidth("tpGeneExprSubsplitCombo");
        syncSubsplitCombo();

        if (db.conf.perturbationField) {
            var perturbFieldInfo = db.findMetaInfo(db.conf.perturbationField);
            var perturbOpts = [{value: "tpPerturb_none", text: "All cells"}];
            var pvc = perturbFieldInfo.valCounts || [];
            for (var pi = 0; pi < pvc.length; pi++)
                perturbOpts.push({value: "tpPerturb_"+pi, text: pvc[pi][0]});

            // measure longest option text before selectize init
            var perturbProbe = document.createElement('span');
            perturbProbe.style.cssText = 'position:absolute;left:-9999px;top:-9999px;visibility:hidden;font-size:14px;white-space:nowrap;padding:0 32px 0 8px';
            document.body.appendChild(perturbProbe);
            var perturbW = 120;
            for (var pi2 = 0; pi2 < perturbOpts.length; pi2++) {
                perturbProbe.textContent = perturbOpts[pi2].text;
                if (perturbProbe.offsetWidth > perturbW) perturbW = perturbProbe.offsetWidth;
            }
            document.body.removeChild(perturbProbe);

            // A single-choice selectize that already holds a value ignores all typing, and
            // "All cells" is always selected, so you could never search the perturbations.
            // Empty the box while the list is open, put the old choice back if nothing new was
            // picked. maxOptions: by default only the first 1000 options are ever listed.
            var perturbLastVal = "tpPerturb_none";
            $("#tpExprPerturbCombo").selectize({
                options: perturbOpts,
                items: ["tpPerturb_none"],
                valueField: "value",
                labelField: "text",
                searchField: "text",
                maxItems: 1,
                maxOptions: perturbOpts.length,
                closeAfterSelect: true,
                onDropdownOpen: function() { if (this.getValue()) this.clear(true); },
                onDropdownClose: function() { if (!this.getValue()) this.setValue(perturbLastVal, true); },
                onBlur: function() { if (!this.getValue()) this.setValue(perturbLastVal, true); },
                onChange: function(val) {
                    if (!val || val === perturbLastVal) return;
                    perturbLastVal = val;
                    onExprPerturbFilterChange();
                }
            });
            // buildToolBar replaces Selectize.prototype.search with one that returns every option
            // (the gene combo searches server-side). This list is local, so restore real filtering.
            $("#tpExprPerturbCombo")[0].selectize.search = function(query) {
                return this.sifter.search(query, this.getSearchOptions());
            };

            // lock selectize control width with !important so selection changes don't resize it
            var perturbStyleEl = document.createElement('style');
            perturbStyleEl.textContent = '#tpExprPerturbCombo + .selectize-control { width: ' + perturbW + 'px !important; }';
            document.head.appendChild(perturbStyleEl);

            // show total cell count initially ("All cells" selected)
            updatePerturbCount(null, pvc, db.conf.sampleCount);
        }

        $("#tpGeneExprMetaCombo").change( onGeneExprMetaComboChange );
        $("#tpGeneExprSubsplitCombo").change( onGeneExprSubsplitComboChange );

        $("#tpBackToCb").click( closeExprView );
        $('#tpCloseButton').click( closeExprView );
        $('#tpGeneExprAddMulti').click( onGeneExprAddGenesClick  );
        $('#tpExprExportSvg').click( onExprExportSvgClick );
        $('#tpExprExportTsv').click( onExprExportTsvClick );

        // toggle filter panels on button click; close on outside click
        $(document.body).on('click', '.tpExprFilterBtn', function(ev) {
            ev.stopPropagation();
            var wrap = $(this).parent();
            var panel = wrap.find('.tpExprFilterPanel');
            panel.toggle();
        });
        $(document).on('click', function(ev) {
            if (!$(ev.target).closest('.tpExprFilterWrap').length) {
                $('.tpExprFilterPanel').hide();
            }
        });


        /*
        $('#tpGeneExprFlipType').click( function() { 
            let button = $('#tpGeneExprFlipType');
            let chartType = button.attr("data-type");
            window.setTimeout(function() {
                buildGeneExprPlotsAddGenes(geneSym, metaName, chartType); 
            }, 5);

            if (chartType==="violin") {
                button.html("Show Violins");
                button.attr("data-type", "violin");
            } else {
                button.html("Show Dotplot");
                button.attr("data-type", "dotplot");
            }
        } );
        */

        //getById("tpGeneExprLimitApply").addEventListener("click", function(ev) {
            //changeUrl({"exprMax": getById("tpGeneExprYLimit").value});
            //buildGeneExprPlotsAddGenes([geneSym], metaName, $("tpGeneExprFlipType").attr("data-type")); 
        //});

        //getById("tpGeneExprYLimitCheck").addEventListener("change", function(ev) {
            // if the checkbox is on, enable the input field
            //let isDisabled = !ev.target.checked;
            //getById("tpGeneExprYLimit").disabled = isDisabled;
            //getById("tpGeneExprLimitApply").disabled = isDisabled;
        //});
        
        // URL variables override everything; otherwise load quickGenes (only first for large datasets); last resort: single gene
        let geneIds;
        if (getVar("exprGene", null) !== null) {
            geneIds = getVar("exprGene", null).split(" ");
        } else if (db.conf.quickGenes && db.conf.quickGenes.length > 0) {
            // Big datasets default to a single gene because dot-plot averages
            // over millions of cells are slow. dotPlotMaxGenes lets a dataset
            // opt into more when its quick genes are a curated per-cell-type
            // panel that is worth the wait. 0 or unset keeps the old behaviour.
            var maxDot = parseInt(db.conf.dotPlotMaxGenes);
            if (!isNaN(maxDot) && maxDot > 0)
                geneIds = db.conf.quickGenes.slice(0, maxDot).map(function(qg) { return qg[0]; });
            else if (db.conf.sampleCount > 200000)
                geneIds = [db.conf.quickGenes[0][0]];
            else
                geneIds = db.conf.quickGenes.map(function(qg) { return qg[0]; });
        } else {
            let geneId = getVar("gene", null);
            if (geneId === null)
                geneId = db.getRandomLocus();
            geneIds = [geneId];
        }

        buildGeneExprPlotsAddGenes(geneIds, metaName); 
    }

    // toolbar buttons that move into the 'More' menu when the window is too narrow, in this order
    var cToolBarCollapseOrder = ["tpOpenXena", "tpOpenGenome", "tpOpenImgButton", "tpHeatButton",
        "tpOpenExprButton", "tpClusterMarkersBtn", "tpOpenDatasetButton"];

    function toolBarOverflows(toolBar) {
        /* true if a visible toolbar element extends past the left edge of the legend bar */
        var limit = window.innerWidth - legendBarWidth;
        var kids = toolBar.children;
        for (var i = 0; i < kids.length; i++) {
            if (kids[i].style.display!=="none" && kids[i].getBoundingClientRect().right > limit)
                return true;
        }
        return false;
    }

    function fitToolBar() {
        /* hide the toolbar buttons that do not fit the window width and list them in the 'More' menu instead */
        var toolBar = getById("tpToolBar");
        var moreButton = getById("tpToolBarMore");
        var moreList = getById("tpToolBarMoreList");
        if (!toolBar || !moreButton || !moreList)
            return;

        moreList.style.display = "none";
        moreList.innerHTML = "";
        moreButton.style.display = "none";
        for (var i = 0; i < cToolBarCollapseOrder.length; i++) {
            var el = getById(cToolBarCollapseOrder[i]);
            if (el) el.style.display = "";
        }
        if (!toolBarOverflows(toolBar))
            return;

        moreButton.style.display = "";
        for (i = 0; i < cToolBarCollapseOrder.length; i++) {
            el = getById(cToolBarCollapseOrder[i]);
            if (!el) continue;
            el.style.display = "none";
            if (!toolBarOverflows(toolBar))
                break;
        }

        // the menu lists the hidden buttons in toolbar order
        var htmls = [];
        var kids = toolBar.children;
        for (i = 0; i < kids.length; i++) {
            var kid = kids[i];
            if (kid.style.display==="none" && cToolBarCollapseOrder.indexOf(kid.id)!==-1)
                htmls.push("<li><a href='#' data-target='"+kid.id+"'>"+kid.innerHTML+"</a></li>");
        }
        moreList.innerHTML = htmls.join("");
    }

    function onToolBarMoreClick(ev) {
        /* show or hide the 'More' menu under its button */
        ev.stopPropagation();
        var list = $('#tpToolBarMoreList');
        $('#tpClusterMarkersList').hide();
        if (list.is(":visible")) {
            list.hide();
            return false;
        }
        var rect = this.getBoundingClientRect();
        list.css({top: rect.bottom + 'px', left: rect.left + 'px'}).show();
        // keep the menu inside the window
        var overRight = rect.left + list.outerWidth() - window.innerWidth + 5;
        if (overRight > 0)
            list.css("left", Math.max(0, rect.left - overRight) + "px");
        return false;
    }

    function onToolBarMoreItemClick(ev) {
        /* user clicked an entry in the 'More' menu: click the hidden toolbar button that it stands for */
        ev.preventDefault();
        ev.stopPropagation();
        $('#tpToolBarMoreList').hide();
        $('#' + this.getAttribute("data-target")).trigger("click");
    }

    function buildToolBar (coordInfo, dataset, fromLeft, fromTop) {
    /* add the tool bar with icons of tools and add under body to the DOM */
        $("#tpToolBar").remove();
        $("#tpToolBarMoreList").remove();
        $("#tpClusterMarkersList").remove();

        var htmls = [];

        htmls.push("<div id='tpToolBar' style='position:absolute;left:"+fromLeft+"px;top:"+fromTop+"px'>");
        htmls.push('<button title="More info about this dataset: abstract, methods, data download, etc." id="tpButtonInfo" type="button" class="gradientBackground ui-button ui-widget ui-corner-all" style="margin-top:3px; margin-left:3px; height: 24px; border-radius:3px; padding-top:3px" data-placement="bottom">Info &amp; Download</button>');

        if (!getVar("suppressOpenButton", false))
            htmls.push('<button id="tpOpenDatasetButton" class="gradientBackground ui-button ui-widget ui-corner-all" style="margin-top:3px; margin-left: 3px; height: 24px; border-radius:3px; padding-top:3px" title="Open another dataset" data-placement="bottom">Open...</button>');

        if (db.conf.fileVersions.supplImageConf)
            htmls.push('<button id="tpOpenImgButton" class="gradientBackground ui-button ui-widget ui-corner-all" style="margin-top:3px; margin-left: 3px; height: 24px; border-radius:3px; padding-top:3px" title="Show supplemental hi-res images submitted with this dataset" data-placement="bottom">Supplemental Images</button>');

        //if (!db.conf.atacSearch)
        htmls.push('<button id="tpOpenExprButton" class="gradientBackground ui-button ui-widget ui-corner-all" style="margin-top:3px; margin-left: 3px; height: 24px; border-radius:3px; padding-top:3px" title="Open Gene Expression Dot Plot Viewer" data-placement="bottom">Gene Expression Plots</button>');

        if (db.conf.markers && db.conf.markers.length > 0) {
            var labelMetaInfo = db.findMetaInfo(db.conf.labelField);
            var clusterLabels = (labelMetaInfo && labelMetaInfo.ui && labelMetaInfo.ui.shortLabels) ? labelMetaInfo.ui.shortLabels :
                (db.conf.markers[0].clusterList || []);
            var clusterMarkersLabel = markerSetLabel(db.conf.clusterMarkersLabel || db.conf.markers[0].shortLabel || "Cluster Markers");
            htmls.push('<button id="tpClusterMarkersBtn" class="gradientBackground ui-button ui-widget ui-corner-all" style="margin-top:3px; margin-left: 3px; height: 24px; border-radius:3px; padding-top:3px" title="Open Cluster Markers for a cell type">'+clusterMarkersLabel+'</button>');
            // dropdown list is appended to body and positioned via JS to avoid wrapper div affecting button alignment
            var listHtmls = ['<div id="tpClusterMarkersList" style="display:none;position:fixed;z-index:9999;background:white;border:1px solid #ccc;border-radius:3px;max-height:300px;overflow-y:auto;min-width:150px;box-shadow:2px 2px 5px rgba(0,0,0,0.2)">'];
            for (var i = 0; i < clusterLabels.length; i++) {
                listHtmls.push('<div class="tpClusterMarkersItem" data-cluster="' + clusterLabels[i].replace(/"/g, '&quot;') + '" style="padding:4px 8px;cursor:pointer;font-size:12px;white-space:nowrap">' + clusterLabels[i] + '</div>');
            }
            listHtmls.push('</div>');
            $('body').append(listHtmls.join(''));
        }

        if (db.conf.showHeatmap)
            htmls.push('<button id="tpHeatButton" class="gradientBackground ui-button ui-widget ui-corner-all" style="margin-top:3px; margin-left: 3px; height: 24px; border-radius:3px; padding-top:3px" title="Show Heatmap" data-placement="bottom">Heatmap</button>');

        //var nextLeft = 220;
        if (db.conf.hubUrl!==undefined) {
            htmls.push('<a target=_blank href="#" id="tpOpenGenome" class="gradientBackground ui-button ui-widget ui-corner-all" style="margin-left: 3px; margin-top:3px; height: 24px; border-radius:3px; padding-top:3px" title="Show sequencing read coverage and gene expression on UCSC Genome Browser" data-placement="bottom">Genome Browser</a>');
            //nextLeft += 155;
            // no IGV button here, to save space: 'Open in IGV' is in the Info & Download dialog
        }

        var xenaId = db.conf.xenaId;
        if (xenaId!==undefined) {
            htmls.push('<a target=_blank href="#" id="tpOpenXena" class="gradientBackground ui-button ui-widget ui-corner-all" style="margin-left: 3px; margin-top:3px; height: 24px; border-radius:3px; padding-top:3px" title="Show gene expression heatmap on UCSC Xena Browser, creates heatmap of current gene (if coloring by gene) and all dataset genes. Click this button also if you have an active Xena window open and want to update the view there." data-placement="bottom">Xena</a>');
            //nextLeft += 80;
        }

        // shown by fitToolBar() when some buttons do not fit the window width
        htmls.push('<button id="tpToolBarMore" class="gradientBackground ui-button ui-widget ui-corner-all" style="display:none; margin-top:3px; margin-left: 3px; height: 24px; border-radius:3px; padding-top:3px" title="The buttons that do not fit the window width">More</button>');
        $('body').append('<ul id="tpToolBarMoreList" class="dropdown-menu" style="display:none; position:fixed; z-index:9999"></ul>');

        if (coordInfo && coordInfo.length>0 && coordInfo[coordInfo.length-1].shortLabel.length > 20)
            //$('.chosen-drop').css({"width": "300px"});
            layoutComboWidth += 50

        //buildLayoutCombo(dataset.coordLabel, htmls, coordInfo, "tpLayoutCombo", layoutComboWidth, nextLeft, 2);
        //nextLeft += 65+layoutComboWidth;

        var nameParts = dataset.name.split("/");
        var parentName = null;
        var grandparentName = null;
        if (nameParts.length > 1) {
            //buildCollectionCombo(htmls, "tpCollectionCombo", 330, nextLeft, 0);
            buildCollectionCombo(htmls, "tpCollectionCombo", 330, null, 1);
            nameParts.pop();
            parentName = nameParts.join("/");
            if (nameParts.length > 1)
                grandparentName = nameParts.slice(0, nameParts.length - 1).join("/");
        }

        htmls.push("</div>");

        $(document.body).append(htmls.join(""));

        $('#tpOpenXena').click(onXenaButtonClick);

        $('#tpOpenGenome').click(onGenomeButtonClick);

        activateTooltip('.tpIconButton');
        activateTooltip('#tpOpenUcsc');
        activateTooltip('#tpOpenDatasetButton');
        activateTooltip('#tpOpenExprButton');
        if (db.conf.showHeatmap) activateTooltip('#tpHeatButton');
        activateTooltip('#tpOpenImgButton');

        $('#tpButtonInfo').click( function() { openDatasetDialog(db.conf, db.name) } );

        $('#tpOpenImgButton').click( function() { openDatasetDialog(db.conf, db.name, "images") } );

        activateCombobox("tpLayoutCombo", layoutComboWidth);

        if (parentName !== null) {
            activateCombobox("tpCollectionCombo", collectionComboWidth);
            if (grandparentName !== null) {
                loadCollectionInfo(grandparentName, function(gpConf) {
                    updateCollectionComboNested("tpCollectionCombo", gpConf, db.conf.name);
                });
            } else {
                loadCollectionInfo(parentName, function(parentConf) {
                    updateCollectionCombo("tpCollectionCombo", parentConf);
                });
            }
        }

        // selective gene or ATAC Color by search box
        var comboLoad = comboLoadGene;
        if (db.conf.atacSearch) {
            comboLoad = comboLoadAtac;
            getById("tpPeakListUpstream").addEventListener("click", onPeakUpstream);
            getById("tpPeakListAll").addEventListener("click", onPeakAll);
            getById("tpPeakListNone").addEventListener("click", onPeakNone);
            activateTooltip("#tpPeakListButtons > button");

        }

        // This is a hack to deactivate the "sifter" functionality of selectize.
        // It turns out that selectize is a very bad dropdown choice for us,
        // as it makes a strong assumption that matching is done on a keyword basis
        // which is not true for chrom ranges.
        // https://gist.github.com/rhyzx/2281e8d1662b7be21716
        Selectize.prototype.search = function (query) {
            return {
                query: query,
                tokens: [], // disable highlight
                items: $.map(this.options, function (item, key) {
                    return {id: key}
                })
            }
        };

        activateGeneCombo("tpGeneCombo", onGeneComboChange);
        $('#tpCollectionCombo').change(onDatasetChange);
        // update the combobox, select the right dataset
        $('#tpLayoutCombo').change(onLayoutChange);
        $('#tpOpenDatasetButton').click(openCurrentDataset);
        $('#tpOpenExprButton').click(buildExprViewWindow);
        if (db.conf.showHeatmap) $('#tpHeatButton').click(switchToHeat);

        $('#tpToolBarMore').click(onToolBarMoreClick);
        // buildToolBar runs on every dataset change: .off() first, so the document handlers are bound only once
        $(document).off('.tpToolBar');
        $(document).on('click.tpToolBar', '#tpToolBarMoreList a', onToolBarMoreItemClick);
        $(document).on('click.tpToolBar', function() {
            $('#tpToolBarMoreList').hide();
            $('#tpClusterMarkersList').hide();
        });

        if (db.conf.markers && db.conf.markers.length > 0) {
            $('#tpClusterMarkersBtn').click(function(e) {
                e.stopPropagation();
                var list = $('#tpClusterMarkersList');
                // when the button is in the 'More' menu, open the list under the 'More' button
                var anchor = (this.style.display==="none") ? getById("tpToolBarMore") : this;
                var rect = anchor.getBoundingClientRect();
                list.css({top: rect.bottom + 'px', left: rect.left + 'px'});
                list.toggle();
            });
            $(document).on('click.tpToolBar', '.tpClusterMarkersItem', function() {
                var clusterName = $(this).attr('data-cluster');
                $('#tpClusterMarkersList').hide();
                onClusterNameClick(clusterName, clusterName, {}, true);
            });
        }

        fitToolBar();
    }

    function metaFieldToLabel(fieldName) {
    /* convert the internal meta field string to the label shown in the UI. Fix underscores, _id, etc */
        if (fieldName==="_id")
            fieldName = capitalize(gSampleDesc)+" identifier";
        else
            fieldName = fieldName.replace(/_/g, " ");
        return fieldName;
    }

    function buildMetaPanel(htmls) {
        /* add html strings for the meta panel to the left side bar */

        // show constant fields (single-value fields removed from coloring) as a compact note at the top
        var constantFields = db.conf.constantFields;
        if (constantFields && Object.keys(constantFields).length > 0) {
            var parts = [];
            for (var key in constantFields)
                parts.push(key.replace(/_/g, " ") + ": " + constantFields[key]);
            htmls.push("<div class='tpConstantFields'>All cells &mdash; " + parts.join(" | ") + "</div>");
        }

        var metaFields = db.conf.metaFields;
        for (var i = 0; i < metaFields.length; i++) {
            var metaInfo = metaFields[i];
            var fieldLabel = metaInfo.label;
            fieldLabel = fieldLabel.replace(/_/g, " ");
            var fieldMouseOver = metaInfo.desc;

            // fields without binning and with too many unique values are greyed out
            var isGrey = (metaInfo.type==="enum" && metaInfo.diffValCount>MAXCOLORCOUNT && metaInfo.binMethod===undefined);

            var addClass = "";
            var addTitle="";
            var customAttr = metaInfo.isCustom ? " data-is-custom='true'" : "";
            htmls.push("<div class='tpMetaBox' data-field-name='"+metaInfo.name+"' id='tpMetaBox_"+i+"'"+customAttr+">");
            if (isGrey) {
                addClass=" tpMetaLabelGrey";
                addTitle=" title='This field contains too many different values. You cannot click it to color on it.'";
            }

            let divId = "tpMetaLabel_"+i;

            htmls.push("<div id='"+divId+"' class='tpMetaLabel"+addClass+"'"+addTitle+">"+fieldLabel);
            if (fieldMouseOver)
                htmls.push('<i title="'+fieldMouseOver+'" '+
                ' class="material-icons tpMetaLabelHelp" style="float:right;font-size:16px">help_outline</i>');
            htmls.push("</div>");

            var styleAdd="";
            if (metaInfo.opt!==undefined) {
                var opt = metaInfo.opt;
                if (opt.fontSize!==undefined)
                    styleAdd = ";font-size:"+metaInfo.opt.fontSize;
            }

            htmls.push("<div class='tpMetaValue' style='"+styleAdd+
                    "' data-field-name='"+metaInfo.name+"' id='tpMeta_" + i + "'>&nbsp;</div>");
            htmls.push("</div>"); // tpMetaBox
        }
        htmls.push("<div style='float:right' id='tpMetaNote' style='display:none; height:1em'></div>");
    }

    function rebuildMetaPanel() {
        $("#tpMetaPanel").empty();
        let htmls = [];
        buildMetaPanel(htmls);
        $("#tpMetaPanel").html(htmls.join(""));
        connectMetaPanel();
    }

    function connectMetaPanel() {
        activateTooltip(".tpMetaLabelHelp");
        $(".tpMetaLabel").click( onMetaClick );
        $(".tpMetaValue").click( onMetaClick );
        $(".tpMetaValue").on("mouseenter", onMetaMouseOver );
        $(".tpMetaValue").on ("mouseout", function() {
            $('#tpMetaTip').hide();
            $('.tpMetaBox').removeClass("tpMetaHover");
            $('.tpMetaBox .tpMetaValue').removeClass("tpMetaHover");
        } );

        // setup the right-click menu
        //var menuItems = [{name: "Use as cluster label"},{name: "Copy field value to clipboard"}];
        var menuItems = [{name: "Copy field value to clipboard"}];
        var menuOpt = {
            selector: ".tpMetaBox",
            items: menuItems,
            className: 'contextmenu-customwidth',
            callback: onMetaRightClick
        };
        $.contextMenu( menuOpt );

        var menuItemsCust = [{name: "Copy field value to clipboard"},
            {name: "Remove this annotation field"},
            {name: "Remove all annotation fields"}];
        var menuOptCust = {
            selector: ".tpMetaBox[data-is-custom]",
            items: menuItemsCust,
            className: 'contextmenu-customwidth',
            callback: onMetaRightClick
        };
        $.contextMenu( menuOptCust );
        // setup the tooltips
        //$('[title!=""]').tooltip();
    }

    function geneNamesFromText(inText) {
        /* split the text of a multi-gene text box into gene names. Several lines: the first word
         * of every line, lines starting with # are skipped. One line: words separated by commas
         * and/or spaces. */
        inText = inText.trim().replace(/\r\n/g,"\n");
        let geneNames = [];
        if (inText.indexOf("\n")!==-1) {
            // multiple lines - use only first word on each line
            let inLines = inText.split("\n");
            for (let l of inLines) {
                if (l.startsWith("#"))
                    continue;
                let part1 = l.trim().split(/[ ,\t]/)[0];
                geneNames.push(part1);
            }
        } else {
            // single line of text - accept comma or space or combinations
            inText = inText.replace(/[,\t]/g, " ");
            inText = inText.replace(/ +/g, " ");
            geneNames = inText.split(" ");
        }
        return geneNames.filter(function(g) { return g!==""; });
    }

    function parseGenesFromTextBox(textBoxQuery, onDone) {
        /* parse the geneIds from a text box that matches selector textBoxQuery. runs onDone(geneIds) when done */
        //let inText = $('#tpMultiGeneText').val();
        let geneNames = geneNamesFromText($(textBoxQuery).val());

        // check if all the inputs are either a geneId or a uniquely resolving gene symbol
        // if not, alert the user, fix the text box by commenting out the errors and stop.
        let outLines = [];
        let allGeneIds = [];
        let errCount = 0;
        let allSyms = [];
        for (let i=0; i < geneNames.length; i++) {
            let geneName = geneNames[i];
            if (db.isGeneId(geneName)) {
                outLines.push(geneName);
                allGeneIds.push(geneName);
                allSyms.push(geneName);
            }
            else {
                // not a gene ID
                let geneIds = db.findGenesExact(geneName);
                if (geneIds.length===0) {
                    outLines.push("# "+geneName+": not found");
                    errCount++;
                } else if (geneIds.length>1) {
                    outLines.push("# "+geneName+": more than one matching gene ID, try entering gene IDs, not symbols");
                    errCount++;
                }
                else {
                    let geneId = geneIds[0];
                    allGeneIds.push(geneId);
                    outLines.push(geneId+" "+geneName);
                    allSyms.push(geneName);
                }
            }
        }

        let outLineStr = outLines.join('\n');
        localStorage.setItem("multiGene", outLineStr);
        if (errCount!==0) {
            alert("At least one of the input geneIds are not found or is not unique. The input was corrected. ");
            $(textBoxQuery).val(outLineStr);
        } else {
            $(".ui-dialog-content").dialog("close");
            //colorByMultiGenes(allGeneIds, null, allSyms.join("+"));
            return { "geneIds":allGeneIds, "syms" : allSyms };
        }
    }

    function onMultiGeneLoadClick (ev) {
    /* user clicked 'load genes below' on the multi gene input dialog box to color the UMAP plot */
        let inGenes = parseGenesFromTextBox("#tpMultiGeneText");
        if (!inGenes) // some genes were not found, the text box now says which
            return;
        colorByMultiGenes(inGenes.geneIds, inGenes.syms);
    }

    function onGeneExprAddGenesLoadClick (ev) {
    /* user clicked 'load genes below' on the multi gene input dialog box to update the dotplot */
        let inGenes = parseGenesFromTextBox("#tpMultiGeneText");
        if (!inGenes) // some genes were not found, the text box now says which
            return;
        // same as adding one gene with the gene combobox
        buildGeneExprPlotsAddGenes(inGenes.geneIds, null);
    }

    function buildMultiGeneBox (htmls, introText, buttonLabel) {
        if (introText===undefined)
            introText = "Enter multiple genes below.";
        if (buttonLabel===undefined)
            buttonLabel = "Load the genes below";
        htmls.push("<div style='margin-bottom:5px'>");
        htmls.push("<span>"+introText+" Either as a single line, separated by commas or spaces.<br>");
        htmls.push("Or as one geneId or symbol per line, in which case only the first word of every line is used.</span>");
        htmls.push("<button id='tpGenesLoad' style='height: 1.3em; width: 200px; float:right'>"+buttonLabel+"</button>");
        htmls.push("</div>");

        htmls.push("<textarea placeholder='Enter or paste gene names here' id='tpMultiGeneText' style='width:100%; height:100%'/>");
    }


    function onGeneExprAddGenesClick() {
        /* user clicked 'Add multiple genes' on the gene expression dialog */
        let htmls = [];
        buildMultiGeneBox(htmls);
        showDialogBox(htmls, "Add genes to Dotplot", {"width": 900, "height":600});

        let lastVal = localStorage.getItem("multiGene");
        if (lastVal !== undefined)
            $("#tpMultiGeneText").val(lastVal);

        $('#tpGenesLoad').click( onGeneExprAddGenesLoadClick );
    }

    function onMultiGeneClick () {
    /* user clicks the 'multi gene' button */
        let htmls = [];
        buildMultiGeneBox(htmls);
        showDialogBox(htmls, "Color cells by the sum of expression values of multiple genes", {"width": 900, "height":600});

        let lastVal = localStorage.getItem("multiGene");
        if (lastVal !== undefined)
            $("#tpMultiGeneText").val(lastVal);

        $('#tpGenesLoad').click( onMultiGeneLoadClick );
    }

    // "My favorite genes": a list of gene symbols or IDs that the user keeps in localStorage, the same
    // list for all datasets. Unlike the dataset genes, they are not colored by expression.
    var cFavGenesKey = "cbFavGenes";

    function favGenesLoad() {
        /* return the favorite genes from localStorage, an array of symbols or geneIds */
        try {
            let favs = JSON.parse(localStorage.getItem(cFavGenesKey));
            if (Array.isArray(favs))
                return favs.filter(function(g) { return typeof g==="string" && g!==""; });
        } catch (e) {
            // localStorage blocked or not valid JSON: no favorites
        }
        return [];
    }

    function favGenesSave(favs) {
        /* write the favorite genes to localStorage. Returns false if this did not work. */
        try {
            localStorage.setItem(cFavGenesKey, JSON.stringify(favs));
            return true;
        } catch (e) {
            return false;
        }
    }

    function favGenesResolve(favs) {
        /* map favorite genes to the genes of the current dataset. Returns an object with
         * .geneInfos (for buildGeneTable) and .missing (names not found in this dataset) */
        let geneInfos = [];
        let missing = [];
        let seen = Object.create(null);
        for (let name of favs) {
            let geneId = null;
            if (db.geneOffsets && Object.prototype.hasOwnProperty.call(db.geneOffsets, name))
                geneId = name;
            else if (db.geneSyns) {
                let geneIds = db.findGenesExact(name);
                if (geneIds.length > 0)
                    geneId = geneIds[0];
            }
            if (geneId===null) {
                missing.push(name);
                continue;
            }
            if (geneId in seen)
                continue;
            seen[geneId] = true;
            let sym = db.getGeneInfo(geneId).sym;
            let mouseOver = "Click to color by "+sym;
            if (sym!==geneId)
                mouseOver += " ("+geneId+")";
            let idSym = (sym===geneId) ? geneId : geneId+"|"+sym;
            geneInfos.push([idSym, mouseOver]);
        }
        return {"geneInfos":geneInfos, "missing":missing};
    }

    function favGenesBuild() {
        /* (re)build the content of the "My favorite genes" section in the left sidebar */
        let favs = favGenesLoad();
        let res = favGenesResolve(favs);
        let plural = getGeneLabelPlural().toLowerCase();

        let htmls = [];
        let help = "Your own list of "+plural+", the same for all datasets. It is saved in this web browser only. "+
            "Click Edit to change it, click any of them to color the plot by it.";
        let noteStr = "<span class='tpHint'>No favorite "+plural+" yet. Click Edit to add some.</span>";
        if (favs.length!==0)
            noteStr = "<span class='tpHint'>None of your favorite "+plural+" are in this dataset.</span>";
        buildGeneTable(htmls, "tpFavGenes", "My favorite "+plural, null, res.geneInfos, noteStr, help, "tpFavGeneCell_");
        if (res.missing.length!==0 && res.geneInfos.length!==0)
            htmls.push("<div class='tpHint' style='padding-left:3px'>Not in this dataset: "+
                htmlEscape(res.missing.join(", "))+"</div>");

        $("#tpFavGenesBox").html(htmls.join(""));
        $("#tpFavGenes_title").append("<button id='tpFavGenesEdit' style='margin-left:6px; font-size:12px; padding:0 6px'>Edit</button>");
        $("#tpFavGenesEdit").click( onFavGenesEditClick );
        $("#tpFavGenes .tpGeneBarCell").click( onGeneClick );
        resizeGeneTableDivs("tpFavGenes");
        activateTooltip("#tpFavGenesBox .hasTooltip");
    }

    function favGenesAdd(geneIds, doReplace) {
        /* append genes of the current dataset to the favorites, as symbols, skipping those already there.
         * doReplace: replace the favorites with these genes instead.
         * Returns the number added, or null if they could not be saved. */
        let favs = doReplace ? [] : favGenesLoad();
        let seen = Object.create(null);
        for (let name of favs)
            seen[name.toLowerCase()] = true;
        let added = 0;
        for (let geneId of geneIds) {
            let name = geneId;
            if (db.geneOffsets && Object.prototype.hasOwnProperty.call(db.geneOffsets, geneId))
                name = db.getGeneInfo(geneId).sym;
            if (name.toLowerCase() in seen || geneId.toLowerCase() in seen)
                continue;
            seen[name.toLowerCase()] = true;
            favs.push(name);
            added++;
        }
        if (!favGenesSave(favs))
            return null;
        if (!db.isAtacMode())
            favGenesBuild();
        return added;
    }

    function onFavGenesSaveClick() {
        /* user clicked 'Save' in the favorite genes dialog */
        let names = geneNamesFromText($("#tpMultiGeneText").val());
        // remove duplicates, ignoring case
        let favs = [];
        let seen = Object.create(null);
        for (let name of names) {
            let key = name.toLowerCase();
            if (key in seen)
                continue;
            seen[key] = true;
            favs.push(name);
        }
        if (!favGenesSave(favs)) {
            alert("Could not save the favorite "+getGeneLabelPlural().toLowerCase()+": this web browser does not allow this page to store data.");
            return;
        }
        $("#tpDialog").dialog("close");
        favGenesBuild();
    }

    function onFavGenesEditClick(ev) {
        /* user clicked 'Edit' next to 'My favorite genes' */
        let plural = getGeneLabelPlural().toLowerCase();
        let htmls = [];
        buildMultiGeneBox(htmls, "Enter your favorite "+plural+" below, they will be saved in this web browser.", "Save");
        showDialogBox(htmls, "My favorite "+plural, {"width": 900, "height":600});
        $("#tpMultiGeneText").val(favGenesLoad().join("\n"));
        $("#tpGenesLoad").click( onFavGenesSaveClick );
        ev.stopPropagation();
    }

    function buildLeftSidebar () {
    /* add the left sidebar with the meta data fields. db.loadConf
     * must have completed before this can be run, we need the meta field info. */
        $("#tpLeftSidebar").remove();
        // setup the tabs
        var tabsWidth = metaBarWidth;

        var htmls = [];
        htmls.push("<div id='tpMetaTip' style='display:none'></div>");
        htmls.push("<div id='tpLeftSidebar' style='position:absolute;left:0px;top:"+menuBarHeight+"px;width:"+metaBarWidth+"px'>");

        //htmls.push("<div class='tpSidebarHeader'>Color By</div>");

        // a bar with the tabs
        htmls.push("<div id='tpLeftTabs'>");
        htmls.push("<ul>");
        htmls.push("<li><a href='#tpAnnotTab'>Annotation</a></li>");
        htmls.push("<li><a href='#tpGeneTab'>"+getGeneLabel()+"</a></li>");
        if (db.conf.coords && db.conf.coords.length > 0)
            htmls.push("<li><a href='#tpLayoutTab'>"+(db.conf.coordLabel || "Layout")+"</a></li>");
        htmls.push("<li><a href='#tpToolsTab'>Tools</a></li>");
        htmls.push("</ul>");

        htmls.push("<div id='tpAnnotTab'>");

        htmls.push('<label style="padding-left: 2px; margin-bottom:8px; padding-top:8px" for="'+"tpMetaCombo"+'">Color by Annotation</label>');
        buildMetaFieldCombo(htmls, "tpMetaComboBox", "tpMetaCombo", 0);
        htmls.push('<label style="padding-left: 2px; margin-bottom:8px; padding-top:8px" for="tpLabelCombo">Label by Annotation</label>');
        htmls = htmlAddInfoIcon(htmls, "Choose a field to generate labels for. Labels will be placed in the center between all the cells with "+
                "this annotation, so this is most useful for fields that label cells that are close together. Numerical "+
                "fields or fields with several hundred values cannot be selected here, as the labels would fill the screen.", "bottom");
        buildMetaFieldCombo(htmls, "tpLabelComboBox", "tpLabelCombo", 0, getActiveLabelField(), "doLabels");

        htmls.push('<div style="padding-top:4px; padding-bottom: 4px; padding-left:2px; padding-right:8px" id="tpHoverHint" class="tpHint">Hover over a '+gSampleDesc+' to update data below</div>');
        htmls.push('<div style="padding-top:4px; padding-bottom: 4px; padding-left:2px; padding-right:8px; display: none" id="tpSelectHint" class="tpHint">Cells are selected. No update on hover.</div>');

        htmls.push("<div id='tpMetaPanel'>");
        buildMetaPanel(htmls);
        htmls.push("</div>"); // tpMetaPanel

        htmls.push("</div>"); // tpAnnotTab

        htmls.push("<div id='tpGeneTab'>");

        buildGeneCombo(htmls, "tpGeneCombo", 0, metaBarWidth-10);

        htmls.push('<div id="splitJoinDiv" style="display:none;padding-left:8px"><input class="form-check-input" type="checkbox" id="splitJoinBox" name="splitJoin" value="splitJoin" /> <label for="splitJoinBox">Show on both sides</label></div>');

        if (db.conf.atacSearch)
            buildPeakList(htmls);

        var geneLabel = getGeneLabel();
        var recentHelp = "Shown below are the 10 most recently searched genes. Click any gene to color the plot on the right-hand side by the gene.";

        buildGeneTable(htmls, "tpRecentGenes", "Recent "+getGeneLabelPlural(),
            "Hover or select cells to update colors here<br>Click to color by "+gFeatDesc, gRecentGenes, null, recentHelp);

        // favorite genes are gene symbols, they do not make sense for ATAC peaks
        if (!db.isAtacMode())
            htmls.push("<div id='tpFavGenesBox'></div>");

        var noteStr = "No genes or peaks defined: Use quickGenesFile in cellbrowser.conf.";
        var geneHelp = "The dataset genes were defined by the dataset submitter, publication author or data wrangler at UCSC. " +
            "Click any of them to color the plot on the right hand side by the gene.";
        if (db.conf.atacSearch)
            geneHelp = "Predefined dataset ranges were defined by the dataset submitter. Click any to color by a list of loci, so a sum of the peaks contained in the range. The exact peaks are listed on mouse over.";
        buildGeneTable(htmls, "tpQuickGenes", "Dataset "+getGeneLabelPlural(), null, db.conf.quickGenes, noteStr, geneHelp);

        buildMarkerSection(htmls);

        htmls.push("</div>"); // tpGeneTab

        htmls.push("<div id='tpLayoutTab'>");
        buildLayoutCombo(db.conf.coordLabel, htmls, db.conf.coords, "tpLayoutCombo", 0, 2);
        htmls.push("</div>"); // tpLayoutTab

        htmls.push("<div id='tpToolsTab'>");
        htmls.push("<div id='tpToolsTabMain' style='padding:8px'>");
        htmls.push("<div style='margin-bottom:8px'><b>Annotations</b></div>");
        htmls.push("<button id='tpToolsNameSel' style='width:100%;margin-bottom:6px'>Name Selection</button>");
        htmls.push("<button id='tpToolsCustomAnnot' style='width:100%'>Manage Custom Annotations</button>");
        if (deAvailable()) {
            htmls.push("<div style='margin:12px 0 8px'><b>Differential expression</b></div>");
            htmls.push("<button id='tpToolsDe' style='width:100%'>Compare two populations&hellip;</button>");
        }
        htmls.push("</div>");
        htmls.push("</div>"); // tpToolsTab

        htmls.push("</div>"); // tpLeftSidebar

        $(document.body).append(htmls.join(""));

        resizeGeneTableDivs("tpRecentGenes");
        resizeGeneTableDivs("tpQuickGenes");
        if (!db.isAtacMode())
            favGenesBuild();

        loadMarkerIndex();
        $("#tpMarkerBrowseBtn").click(onMarkerBrowseClick);

        activateTooltip('.hasTooltip');

        $("#tpResetColors").click ( function() { 
            removeSplit(renderer);
            colorByDefaultField(undefined, true) 
            activateTab();
        });

        $("#splitJoinBox").on("change", function() {
            renderer.childPlot.activatePlot();
            var colorBy = getVar("gene");
            colorByLocus(colorBy);
        });

        $("#tpSplitOnGene").click ( function() { 
            if (renderer.isSplit())
            {
                removeSplit(renderer);
            } else {
                $("#tpSplitOnGene").text(splitButtonLabel(false));
                activateSplit();
                colorByDefaultField(undefined, true) 
                renderer.childPlot.activatePlot();
            }
        });

        $("#tpMultiGene").click ( onMultiGeneClick );

        $("#tpLeftTabs").tabs();
        activateTab();

        $("#tpToolsNameSel").click(onSelectNameClick);
        $("#tpToolsCustomAnnot").click(onCustomAnnotationsManagerClick);
        $("#tpToolsDe").click(deOpen);

        $('.tpGeneBarCell').click( onGeneClick );
        $('#tpChangeGenes').click( onChangeGenesClick );

        $('#tpSetRadiusAlphaButton').click( onSetRadiusAlphaClick );
        $('#radiusAlphaForm').on("submit",function(event){event.preventDefault()}); // do not reload page when submit clicked

        activateCombobox("tpMetaCombo", metaBarWidth-10);
        $("#tpMetaCombo").change( onMetaComboChange );

        activateCombobox("tpLabelCombo", metaBarWidth-10);
        $("#tpLabelCombo").change( onLabelComboChange );
        connectMetaPanel();
    }

    function makeTooltipCont() {
        /* make a div for the tooltips */
        var ttDiv = document.createElement('div');
        ttDiv.id = "tpTooltip";
        ttDiv.style.position = "absolute";
        //ttDiv.style.left = left+"px";
        //ttDiv.style.top = top+"px";
        ttDiv.style["padding"]="2px";
        ttDiv.style["border"]=`1px solid ${lightMode === 1 ? "black" : "white"}`;
        ttDiv.style["border-radius"]="2px";
        ttDiv.style["display"]="none";
        ttDiv.style["cursor"]="pointer";
        ttDiv.style["background-color"]=lightMode === 1 ? "rgba(255, 255, 255, 0.85)" : "rgba(0, 0, 0, 0.85)";
        ttDiv.style["box-shadow"]="0px 2px 4px rgba(0,0,0,0.3)";
        ttDiv.style["user-select"]="none";
        ttDiv.style["z-index"]="10000019";
        return ttDiv;
    }

    function showIntro(addFirst) {
        /* add the intro.js data */
        //var htmls = [];
        //htmls.push("<a href='http://example.com/' data-intro='Hello step one!'></a>");
        //$(document.body).append(htmls.join(""));

        localStorage.setItem("introShown", "true");
        activateTab("meta");
        var intro = introJs();
        intro.setOption("hintAnimation", false);
        intro.setOption("exitOnEsc", true);
        intro.setOption("exitOnOverlayClick", true);
        intro.setOption("scrollToElement", false);

        intro.setOption("doneLabel", "Close this window");
        intro.setOption("skipLabel", "Stop the tutorial");

        // A step can carry a "tab" property (meta/gene/layout). Before each step
        // is shown, open that tab in the left sidebar, so the element the step
        // points at is actually visible, e.g. the Gene tab during "color by gene".
        // A step whose element is a top-menu <li class="dropdown"> (e.g. the View
        // or File menu) gets that menu opened, so the item the text refers to
        // (Split screen, Download image) is visible instead of just the closed bar.
        intro.onbeforechange(function() {
            var step = this._introItems[this._currentStep];
            // close any menu a previous step left open, drop any item highlight
            $('#tpMenuBar li.dropdown.open').removeClass('open');
            $('#tpMenuBar .introMenuHilite').removeClass('introMenuHilite');
            if (step && step.tab)
                activateTab(step.tab);
            // A step can carry an "openMenu" selector for a menu item. Its element
            // is the whole dropdown menu, so intro.js lights up the entire open menu
            // and puts the tooltip beside it (not on top of the items). We open the
            // menu and mark the one item the step is about. Do it twice: once now, so
            // the menu has a real size when intro measures it for placement, and once
            // after a timeout, because the click on the "Next" button bubbles to the
            // document where Bootstrap closes all dropdowns right after this runs. The
            // deferred call re-opens the menu once that click has settled.
            if (step && step.openMenu) {
                var openMenu = function() {
                    $(step.openMenu).closest('.dropdown').addClass('open');
                    $(step.openMenu).addClass('introMenuHilite');
                };
                openMenu();
                setTimeout(openMenu, 0);
            }
        });

        // no menu left open, no highlight left behind when the tutorial closes
        intro.onexit(function() {
            $('#tpMenuBar li.dropdown.open').removeClass('open');
            $('#tpMenuBar .introMenuHilite').removeClass('introMenuHilite');
        });

        if (addFirst) {
            intro.setOption("skipLabel", "I know. Close this window.");
            intro.addStep({
                element: document.querySelector('#tpHelpButton'),
                intro: "Are you here for the first time and wondering what this is?<br>The tutorial takes only 2 minutes. To skip the tutorial now, click 'I know' below or press Esc.<br>You can always show it again by clicking 'Help > Tutorial'.",
              });
        }

        intro.addSteps(
            [
              {
                intro: "In the center of the window, each circle represents a "+gSampleDesc+". Move the mouse over a "+gSampleDesc+" and its annotations and gene expression values appear in the panel on the left.",
                element: document.querySelector('#mpCanvas'),
                position: 'auto'
              },
              {
                intro: "The text on the plot shows the cluster names. Move the mouse over a label and all "+gSampleDesc+"s in that cluster grow larger and are highlighted. Click a label to open the list of marker genes for the cluster.",
                element: document.querySelector('#mpCanvas'),
                position: 'auto'
              },
              {
                element: document.querySelector('#tpButtonInfo'),
                intro: "Click 'Info &amp; Download' to read this dataset's abstract and methods, find out how to cite it, and download the underlying expression matrix, metadata and other files.",
                position: 'bottom'
              },
              {
                element: document.querySelector('#tpLeftSidebar'),
                intro: "Color the "+gSampleDesc+"s by an annotation such as cluster, sample or donor: pick a field from the 'Color by Annotation' dropdown or simply click it. Fields with hundreds of values cannot be used, as there are not enough distinct colors.",
                position: 'auto',
                tab: 'meta'
              },
              {
                element: document.querySelector('#tpLeftSidebar'),
                intro: "Most datasets have more than one layout, e.g. UMAP and t-SNE. Switch between the available layouts here.",
                position: 'auto',
                tab: 'layout'
              },
              {
                element: document.querySelector('#tpLeftSidebar'),
                intro: "Color by gene expression: search for a gene in the box, or click one of the dataset genes listed below it. The "+gSampleDesc+"s are then colored by that gene's expression level.",
                position: 'auto',
                tab: 'gene'
              },
              {
                element: document.querySelector('#tpOpenExprButton'),
                intro: "Click 'Gene Expression Plots' to compare the expression of genes across clusters as a dot plot or heatmap. Inside that window, 'Multi Gene' mode lets you enter a whole list of genes at once.",
                position: 'auto'
              },
              {
                element: document.querySelector('#mpIconModeSelect'),
                intro: "These tools change what the mouse does: move the view, select "+gSampleDesc+"s with a rectangle or a freehand lasso, click to select a whole cluster, or zoom to a rectangle. You can also select using the checkboxes in the legend, or with Edit > Find Cells.",
                position: 'auto'
              },
              {
                element: document.querySelector('#tpSplitMenu').closest('.dropdown-menu'),
                openMenu: '#tpSplitMenu',
                intro: "Use View > Split screen (or press 't') to show two plots side by side, handy for comparing two genes or two layouts of the same "+gSampleDesc+"s.",
                position: 'right'
              },
              {
                element: document.querySelector('#tpLegendBar'),
                intro: "The legend shows the current colors. Click an entry to select those "+gSampleDesc+"s, click a color swatch to change it, or choose a palette from the 'Colors' menu. When "+gSampleDesc+"s are selected and you color by a gene, a violin plot appears at the bottom right.",
                position: 'left'
              },
              {
                element: document.querySelector('#tpOpenDatasetButton'),
                intro: "Click 'Open...' to browse all the other datasets on this server and load a different one. You can narrow the list by organism, tissue, disease and other categories.",
                position: 'bottom'
              },
              {
                element: document.querySelector('#tpSaveImage').closest('.dropdown-menu'),
                openMenu: '#tpSaveImage',
                intro: "Use File > Download image to save the current plot as a PNG or SVG for a figure or slide. The web address in your browser always reflects the current view, so you can copy it from the address bar to show a colleague exactly what you see.",
                position: 'right'
              },
              {
                intro: "That's it! If you need a dataset that is not here yet, send us a link. If you have your own data, email it to cells@ucsc.edu and we can add it, hidden until publication. To run your own cell browser on your own webserver, see 'Help > Setup your own'."
              },
            ]);
        intro.start();
    }

     /**
     https://gist.github.com/mjackson/5311256
     * Converts an HSL color value to RGB. Conversion formula
     * adapted from http://en.wikipedia.org/wiki/HSL_color_space.
     * Assumes h, s, and l are contained in the set [0, 1] and
     * returns r, g, and b in the set [0, 255].
     *
     * @param   Number  h       The hue
     * @param   Number  s       The saturation
     * @param   Number  l       The lightness
     * @return  Array           The RGB representation
     */
    function hue2rgb(p, q, t) {
      if (t < 0) t += 1;
      if (t > 1) t -= 1;
      if (t < 1/6) return p + (q - p) * 6 * t;
      if (t < 1/2) return q;
      if (t < 2/3) return p + (q - p) * (2/3 - t) * 6;
      return p;
    }

    function hslToRgb(h, s, l) {
      var r, g, b;

      if (s === 0) {
	r = g = b = l; // achromatic
      } else {
	var q = l < 0.5 ? l * (1 + s) : l + s - l * s;
	var p = 2 * l - q;

	r = hue2rgb(p, q, h + 1/3);
	g = hue2rgb(p, q, h);
	b = hue2rgb(p, q, h - 1/3);
      }

      return [ r * 255, g * 255, b * 255 ];
    }

    function makePseudoPalette(col, n) {
        /* return a list of identical colors */
        var pal = [];
        for (var i=1; i<n+1; i++) {
            pal.push( col );
        }
    }

    function makeHslPalette(hue, n) {
        /* return a list of n hexcodes from hue to white */
        var pal = [];
        for (var i=1; i<n+1; i++) {
            var c = hslToRgb(hue, 1.0, (0.35+((n-i)/n*0.65)));
            pal.push( palette.rgbColor(c[0]/255, c[1]/255, c[2]/255));
        }
        return pal;
    }

    function isDark(c) {
	/* c is a six-digit hexcode, return true if it's a dark color */
	// from https://stackoverflow.com/questions/12043187/how-to-check-if-hex-color-is-too-black
	var rgb = parseInt(c, 16);   // convert rrggbb to decimal
	var r = (rgb >> 16) & 0xff;  // extract red
	var g = (rgb >>  8) & 0xff;  // extract green
	var b = (rgb >>  0) & 0xff;  // extract blue

	var luma = 0.2126 * r + 0.7152 * g + 0.0722 * b; // per ITU-R BT.709

	return (luma < 40);
    }

    function makePercPalette(palName, n) {
        /* palettes from https://github.com/politiken-journalism/scale-color-perceptual */
        var pal = [];
        var step = 1/n;

        var func = null;
        var doRev = false;
        switch (palName) {
            case 'inferno' : func =  scale.color.perceptual.inferno; doRev=true; break;
            case 'viridis' : func =  scale.color.perceptual.viridis; doRev=true; break;
            case 'magma' : func =  scale.color.perceptual.magma; doRev=true; break;
            case 'plasma' : func =  scale.color.perceptual.plasma; doRev=true; break;
        }

        for (let x=0; x<n; x++) {
            pal.push(func(x*step).substr(1));
        }

        if (pal.length!==n && DEBUG)
            console.log("palette is too small");

        if (doRev)
            pal = pal.reverse();

        return pal;
    }

    function makeTatarizePalette(n) {
    /* suggested by Niko Papadopoulos from Detlev Arendt's group see http://godsnotwheregodsnot.blogspot.com/2012/09/color-distribution-methodology.html */
        var pal = ["000000", "FFFF00", "1CE6FF", "FF34FF", "FF4A46", "008941", "006FA6", "A30059",
                "FFDBE5", "7A4900", "0000A6", "63FFAC", "B79762", "004D43", "8FB0FF", "997D87",
                "5A0007", "809693", "FEFFE6", "1B4400", "4FC601", "3B5DFF", "4A3B53", "FF2F80",
                "61615A", "BA0900", "6B7900", "00C2A0", "FFAA92", "FF90C9", "B903AA", "D16100",
                "DDEFFF", "000035", "7B4F4B", "A1C299", "300018", "0AA6D8", "013349", "00846F",
                "372101", "FFB500", "C2FFED", "A079BF", "CC0744", "C0B9B2", "C2FF99", "001E09",
                "00489C", "6F0062", "0CBD66", "EEC3FF", "456D75", "B77B68", "7A87A1", "788D66",
                "885578", "FAD09F", "FF8A9A", "D157A0", "BEC459", "456648", "0086ED", "886F4C",
                "34362D", "B4A8BD", "00A6AA", "452C2C", "636375", "A3C8C9", "FF913F", "938A81",
                "575329", "00FECF", "B05B6F", "8CD0FF", "3B9700", "04F757", "C8A1A1", "1E6E00",
                "7900D7", "A77500", "6367A9", "A05837", "6B002C", "772600", "D790FF", "9B9700",
                "549E79", "FFF69F", "201625", "72418F", "BC23FF", "99ADC0", "3A2465", "922329",
                "5B4534", "FDE8DC", "404E55", "0089A3", "CB7E98", "A4E804", "324E72", "6A3A4C"];
        return pal.slice(0, n);
    }

    function blueWhiteRedPalette(n) {
        const toHex = (v) => {
            const h = v.toString(16);
            return h.length === 1 ? "0" + h : h;
        };
    
        const mix = (a, b, t) => a + (b - a) * t;
    
        const colors = [];
        for (let i = 0; i < n; i++) {
            const t = i / (n - 1);
    
            let r, g, b;
            if (t < 0.5) {
                // blue (0,0,255) → white (255,255,255)
                const u = t / 0.5;
                r = mix(0,   255, u);
                g = mix(0,   255, u);
                b = mix(255, 255, u);
            } else {
                // white (255,255,255) → red (255,0,0)
                const u = (t - 0.5) / 0.5;
                r = mix(255, 255, u);
                g = mix(255,   0, u);
                b = mix(255,   0, u);
            }
    
            const hex = toHex(Math.round(r)) + toHex(Math.round(g)) + toHex(Math.round(b));
            colors.push(hex);
        }
    
        return colors;
    }

    function makeColorPalette(palName, n) {
    /* return an array with n color hex strings */
    /* Use Google's palette functions for now, first Paul Tol's colors, if that fails, use the usual HSV rainbow
     * This code understands our special palette, tol-sq-blue
    */
        var pal = [];
        if (n===2)
            pal = ["0000FF","FF0000"];
        else if (palName==="blues")
            pal = makeHslPalette(0.6, n);
        else if (palName==="blueWhiteRed")
            pal = blueWhiteRedPalette(n);
        else if (palName==="blue")
            pal = makePseudoPalette([255,0,0], n);
        else if (palName==="magma" || palName==="viridis" || palName==="inferno" || palName=="plasma")
            pal = makePercPalette(palName, n);
        else if (palName==="iwanthue")
            pal = iWantHue(n);
        else if (palName==="reds")
            pal = makeHslPalette(0.0, n);
        else if (palName==="tatarize")
            pal = makeTatarizePalette(n);
        else {
            var realPalName = palName.replace("tol-sq-blue", "tol-sq");
            pal = palette(realPalName, n);
            if (palName==="tol-sq-blue")
                pal[0]='f4f7ff';
        }

        // fixed-size palettes run out: Tatarize has 104 colors, Iwanthue 30 (and returns null above
        // that). Keep their colors and give the remaining values rainbow colors, so none is left without one
        if (!pal)
            pal = [];
        if (pal.length < n)
            pal = pal.concat(palette("rainbow", n - pal.length));

        return pal;
    }

    function colorByCluster() {
    /* called when meta and coordinates have been loaded: scale data and color by meta field  */
        //setZoomRange();
    }

    function loadClusterTsv(fullUrl, func, divName, clusterName, errorMsg) {
    /* load a tsv file relative to baseUrl and call a function when done */
        function conversionDone(data) {
            Papa.parse(data, {
                    complete: function(results, localFile) {
                                func(results, localFile, divName, clusterName);
                            },
                    error: function(err, file) {
                                if (divName!==undefined)
                                    alert("could not load "+fullUrl);
                            }
                    });
        }

        function onTsvLoadDone(res) {
            if (res.target.status === 404 || res.target.status === 0) {
                if (divName !== undefined) {
                    var el = document.getElementById(divName);
                    el.innerHTML = '<p style="padding:8px 10px 0 10px">'+(errorMsg || "No markers found for this cluster.")+'</p>';
                }
                return;
            }
            var data = res.target.response;
            if (res.target.responseURL.endsWith(".gz")) {
                data = pako.ungzip(data);
                //data = String.fromCharCode.apply(null, data); // only good for short strings
                data = arrayBufferToString(data, conversionDone);
            }
            else
                conversionDone(data);
        }

    var req = new XMLHttpRequest();
    req.addEventListener("load", onTsvLoadDone);
    req.addEventListener("error", function() { alert("error")});
    req.open('GET', fullUrl, true);
    req.responseType = "arraybuffer";
    req.send();
    }

    function removeFocus() {
    /* called when the escape key is pressed, removes current focus and puts focus to nothing */
        window.focus();
        if (document.activeElement) {
                document.activeElement.blur();
        }

    }

    function onKeyboardShortcutsClick() {
        var sections = [
            {title: "Navigation", shortcuts: [
                ["space",         "Reset zoom to 100%"],
                ["+",             "Zoom in"],
                ["-",             "Zoom out"],
                ["↑ ↓ ← → / i j k l", "Pan"],
                ["z",             "Zoom mode"],
                ["m",             "Move/pan mode"],
            ]},
            {title: "Selection", shortcuts: [
                ["s",             "Select mode"],
                ["s a",           "Select all visible"],
                ["s n",           "Select none"],
                ["s i",           "Invert selection"],
                ["s s",           "Name selection (annotate)"],
            ]},
            {title: "View", shortcuts: [
                ["t",             "Toggle split screen"],
                ["h",             "Toggle heatmap"],
                ["c l",           "Hide / show labels"],
            ]},
            {title: "Search & Navigate", shortcuts: [
                ["g",             "Focus gene search"],
                ["m",             "Open metadata field picker"],
                ["d",             "Open dataset picker"],
                ["o",             "Open dataset dialog"],
                ["f c",           "Find cells..."],
                ["f i",           "Find by ID..."],
            ]},
            {title: "Annotations", shortcuts: [
                ["c a",           "Custom Annotations manager"],
            ]},
            {title: "Background", shortcuts: [
                ["b s",           "Set selected as background"],
                ["b r",           "Reset background"],
            ]},
        ];

        var htmls = [];
        htmls.push('<div style="display:flex;flex-wrap:wrap;gap:16px">');
        sections.forEach(function(sec) {
            htmls.push('<div style="min-width:220px;flex:1">');
            htmls.push('<div style="font-weight:bold;margin-bottom:6px;border-bottom:1px solid #ddd;padding-bottom:3px">'+sec.title+'</div>');
            htmls.push('<table style="border-collapse:collapse;width:100%">');
            sec.shortcuts.forEach(function(pair) {
                htmls.push('<tr>');
                htmls.push('<td style="padding:2px 10px 2px 0;white-space:nowrap;font-family:monospace;font-size:0.9em;color:#444">'+pair[0]+'</td>');
                htmls.push('<td style="padding:2px 0;color:#555;font-size:0.9em">'+pair[1]+'</td>');
                htmls.push('</tr>');
            });
            htmls.push('</table></div>');
        });
        htmls.push('</div>');

        showDialogBox(htmls, "Keyboard Shortcuts", {showOk: true, height: 480, width: 660});
    }

    function setupKeyboard() {
    /* bind the keyboard shortcut keys */
        phoneHome();
        Mousetrap.bind('o', openCurrentDataset);
        Mousetrap.bind('c m', onMarkClearClick);
        Mousetrap.bind('h m', onMarkClick);

        Mousetrap.bind('space', onZoom100Click);

        Mousetrap.bind('z', function() { activateMode("zoom"); });
        Mousetrap.bind('m', function() { activateMode("move"); });
        Mousetrap.bind('s', function() { activateMode("select"); });

        Mousetrap.bind('-', onZoomOutClick);
        Mousetrap.bind('+', onZoomInClick);
        Mousetrap.bind('s n', onSelectNoneClick);
        Mousetrap.bind('s a', onSelectAllClick);
        Mousetrap.bind('s i', onSelectInvertClick);
        Mousetrap.bind('s s', onSelectNameClick);
        Mousetrap.bind('c a', onCustomAnnotationsManagerClick);

        Mousetrap.bind('b s', onBackgroudSetClick);
        Mousetrap.bind('b r', onBackgroudResetClick);

        Mousetrap.bind('m', function() {$('#tpMetaCombo').trigger("chosen:open"); return false;});
        Mousetrap.bind('d', function() {$('#tpDatasetCombo').trigger("chosen:open"); return false;});
        //Mousetrap.bind('l', function() {$('#tpLayoutCombo').trigger("chosen:open"); return false;});
        Mousetrap.bind('g', function() {
            var el = getById("tpGeneCombo");
            if (el && el.selectize) el.selectize.focus();
            else if ($("#tpGeneCombo_chosen").length > 0) $("#tpGeneCombo").trigger("chosen:open");
            else $("#tpGeneCombo").select2('open');
            return false;
        });
        Mousetrap.bind('c l', onHideShowLabelsClick );
        Mousetrap.bind('f c', onFindCellsClick );
        Mousetrap.bind('f i', function() { onSelectByIdClick(); return false; } );
        Mousetrap.bind('t', onSplitClick );
        Mousetrap.bind('h', onHeatClick );

        Mousetrap.bind('up', function() { renderer.movePerc(0, 0.1); renderer.drawDots(); } );
        Mousetrap.bind('left', function() { renderer.movePerc(-0.1, 0); renderer.drawDots(); } );
        Mousetrap.bind('right', function() { renderer.movePerc(0.1, 0); renderer.drawDots(); } );
        Mousetrap.bind('down', function() { renderer.movePerc(0, -0.1); renderer.drawDots(); } );

        // yay vim
        Mousetrap.bind('i', function() { renderer.movePerc(0, 0.1); renderer.drawDots(); } );
        Mousetrap.bind('j', function() { renderer.movePerc(-0.1, 0); renderer.drawDots(); } );
        Mousetrap.bind('l', function() { renderer.movePerc(0.1, 0); renderer.drawDots(); } );
        Mousetrap.bind('k', function() { renderer.movePerc(0, -0.1); renderer.drawDots(); } );

        Mousetrap.bind('?', onKeyboardShortcutsClick);

        //Mousetrap.stopCallback = function(e, element, combo) {
            //var doStop = (element.tagName == 'INPUT' || element.tagName == 'SELECT' || element.tagName == 'TEXTAREA' || (element.contentEditable && element.contentEditable == 'true'));
            //if(DEBUG) console.log(e, element, combo);
            //return doStop;
        //};
    }

    // https://stackoverflow.com/a/33861088/233871
    function isInt(x) {
        return (typeof x==='number') && x % 1 === 0;
    }

    function naturalSort (a, b) {
    /* copied from https://github.com/Bill4Time/javascript-natural-sort/blob/master/naturalSort.js */
    /* "use strict"; */
    var re = /(^([+\-]?(?:0|[1-9]\d*)(?:\.\d*)?(?:[eE][+\-]?\d+)?)?$|^0x[0-9a-f]+$|\d+)/gi,
        sre = /(^[ ]*|[ ]*$)/g,
        dre = /(^([\w ]+,?[\w ]+)?[\w ]+,?[\w ]+\d+:\d+(:\d+)?[\w ]?|^\d{1,4}[\/\-]\d{1,4}[\/\-]\d{1,4}|^\w+, \w+ \d+, \d{4})/,
        hre = /^0x[0-9a-f]+$/i,
        ore = /^0/,
        i = function(s) { return naturalSort.insensitive && ('' + s).toLowerCase() || '' + s; },
        // convert all to strings strip whitespace
        x = i(a).replace(sre, '') || '',
        y = i(b).replace(sre, '') || '',
        // chunk/tokenize
        xN = x.replace(re, '\0$1\0').replace(/\0$/,'').replace(/^\0/,'').split('\0'),
        yN = y.replace(re, '\0$1\0').replace(/\0$/,'').replace(/^\0/,'').split('\0'),
        // numeric, hex or date detection
        xD = parseInt(x.match(hre), 16) || (xN.length !== 1 && x.match(dre) && Date.parse(x)),
        yD = parseInt(y.match(hre), 16) || xD && y.match(dre) && Date.parse(y) || null,
        oFxNcL, oFyNcL;
    // first try and sort Hex codes or Dates
    if (yD) {
        if ( xD < yD ) { return -1; }
        else if ( xD > yD ) { return 1; }
    }
    // natural sorting through split numeric strings and default strings
    for(var cLoc=0, numS=Math.max(xN.length, yN.length); cLoc < numS; cLoc++) {
        // find floats not starting with '0', string or 0 if not defined (Clint Priest)
        oFxNcL = !(xN[cLoc] || '').match(ore) && parseFloat(xN[cLoc]) || xN[cLoc] || 0;
        oFyNcL = !(yN[cLoc] || '').match(ore) && parseFloat(yN[cLoc]) || yN[cLoc] || 0;
        // handle numeric vs string comparison - number < string - (Kyle Adams)
        if (isNaN(oFxNcL) !== isNaN(oFyNcL)) { return (isNaN(oFxNcL)) ? 1 : -1; }
        // rely on string comparison if different types - i.e. '02' < 2 != '02' < '2'
        else if (typeof oFxNcL !== typeof oFyNcL) {
            oFxNcL += '';
            oFyNcL += '';
        }
        if (oFxNcL < oFyNcL) { return -1; }
        if (oFxNcL > oFyNcL) { return 1; }
    }
    return 0;
}

    function sortPairsBy(countList, sortBy) {
    /* sort an array in the format [name, count] by either name (using naturalSort) or count */
        var isSortedByName = null;

        if (sortBy==="name") {
            countList.sort(function(a, b) { return naturalSort(a[0], b[0]); });  // I have a feeling that this is very slow...
            isSortedByName = true;
        }
        else if (sortBy=="count") {
            // sort this list by count
            countList = countList.sort(function(a, b){ return b[1] - a[1]; }); // reverse-sort by count
            isSortedByName = false;
        } else {
            isSortedByName = false;
        }

        var ret = {};
        ret.list = countList;
        ret.isSortedByName = isSortedByName;
        // pallette should be a gradient for data types where this makes sense
        return ret;
    }

    function plotSelection(coords) {
    /* redraw block dots of current selection
       Redrawing makes sure that they are not hidden underneath others.
    */
        for (var i = 0; i < coords.length; i++) {
            var x = coords[i][0];
            var y = coords[i][1];
            var fill = coords[i][2];
            var dot = drawCircle(x, y, fill, 0x000000);
            stage.addChild(dot);
            visibleGlyps.push(dot);
        }
    }

    function removeCellIds(coords, cellIds) {
    /* remove all coords that are in an object of cellIds */
        var newCoords = [];
        for (var i = 0; i < coords.length; i++) {
            var coord = coords[i];
            var cellId = coord[0];
            if (!(cellId in cellIds))
                newCoords.push(coord);
        }
        return newCoords;
    }

    function showOnlyCellIds(coords, cellIds) {
    /* keep only coords that are in an object of cellIds */
        var newCoords = [];
        for (var i = 0; i < coords.length; i++) {
            var coord = coords[i];
            var cellId = coord[0];
            if (cellId in cellIds)
                newCoords.push(coord);
        }
        return newCoords;
    }

    function countValues(arr) {
        var counts = {};
        for (var i = 0; i < arr.length; i++) {
                counts[arr[i]] = 1 + (counts[arr[i]] || 0);
        }
        var countArr = Object.entries(counts);
        return countArr
    }

    function makeLabelRenames(metaInfo) {
        /* return an obj with old cluster name -> new cluster name */
        var valCounts = metaInfo.valCounts;
        if (valCounts===undefined) { // 'int' and 'float' types do not have their values counted yet
            // this doesn't work because the values are not loaded yet, requires moving this call to
            // later
            //metaInfo.valCounts = countValues(metaInfo.arr);
            alert("cannot label on numeric fields, please use the enumFields option in cellbrowser.conf");
        }
        var newLabels = metaInfo.ui.shortLabels;

        var oldToNew = {};
        for (var i = 0; i < valCounts.length; i++) {
            var oldLabel = valCounts[i][0];
            var newLabel = newLabels[i];
            oldToNew[oldLabel] = newLabel;
        }
        return oldToNew;
    }

    function getClusterFieldInfo() {
        var clusterFieldName = renderer.getLabelField();
        var clusterMetaInfo = db.findMetaInfo(clusterFieldName);
        return clusterMetaInfo;
    }

    function rendererUpdateLabels(metaInfo) {
        /* update the labels in the renderer from the metaInfo data. */
        var oldToNew = makeLabelRenames(metaInfo);

        var oldRendLabels = null;
        if (renderer.origLabels) {
            oldRendLabels = renderer.origLabels;
        }
        else {
            oldRendLabels = renderer.getLabels();
            renderer.origLabels = oldRendLabels;
        }

        var newRendLabels = [];
        for (var i = 0; i < oldRendLabels.length; i++) {
            var oldLabel = oldRendLabels[i];
            var newLabel = oldToNew[oldLabel];
            newRendLabels.push(newLabel);
        }
        renderer.setLabels(newRendLabels);
    }

    function onLegendHover(ev) {
        /* mouse enters a legend row (checkbox, color, label or percentage): fatten its cells */
        var labelEl = $(ev.currentTarget).find(".tpLegendLabel")[0];
        if (!labelEl)
            return;
        var legendId = parseInt(labelEl.id.split("_")[1]);
        var legendLabel = labelEl.innerText;
        var intKey = parseInt(labelEl.getAttribute("data-intkey"));
        onClusterNameHover(legendLabel, legendId, ev, true, false, isNaN(intKey) ? undefined : intKey);
    }

    function onLegendLeave(ev) {
        /* mouse leaves the legend rows: back to normal drawing */
        hideTooltip();
        resetFattening();
    }

    function onLegendLabelClick(ev) {
    /* called when user clicks on legend entry. */

        var legendId = parseInt(ev.target.id.split("_")[1]);
        //var colorIndex = gLegend.rows[legendId].intKey;
        $("#tpLegendCheckbox_" + legendId).click();
    }

    function onSortByClick (ev) {
    /* flip the current legend sorting */
        var sortBy = null;
        if (ev.target.parentElement.id.endsWith("Col1")) // column 1 is the Name
            sortBy = "name"
        else
            sortBy = "freq";

        saveToUrl("s_"+gLegend.metaInfo.name,sortBy, gLegend.defaultSortBy);
        legendSort(sortBy);
        $(".tooltip").hide();
        buildLegendBar();
    }


    function onMetaRightClick (key, options) {
    /* user right-clicks on a meta field */
        var triggerEl = options.$trigger[0];
        var metaIdx = triggerEl.id.split("_")[1];
        var fieldName = triggerEl.getAttribute('data-field-name');
        if (key===0) {
            copyToClipboard("#tpMeta_"+metaIdx);
        } else if (key===1) {
            removeOneCustomAnnotation(fieldName);
        } else if (key===2) {
            resetCustomAnnotations();
        }
    }

    //function onLegendRightClick (key, options) {
    /* user right-clicks on a legend label */
        //var selEls = $(".tpLegendSelect")
        //var legendIds = [];
        //for (var i = 0; i < selEls.length; i++) {
            //var selEl = selEls[i];
            //var legendId = parseInt(selEl.id.split("_")[1]);
            //legendIds.push(legendId);
        //}

        //var cellIds = findCellIdsForLegendIds(gClasses, legendIds);
        //var mode;
        //if (key==0) // hide
            //mode = "hide";
        //else
            //mode = "showOnly";
        //filterCoordsAndUpdate(cellIds, mode);
    //}

    function setLegendHeaders(type) {
    /* set the headers of the right-hand legend */
        if (type==="category") {
            $('#tpLegendCol1').html('<span title="select all checkboxes below" id="tpLegendClear" style="font-size: 20px; vertical-align: middle">&#9745;</span><span class="tpLegendHover" title="click to sort by name" style="position: relative; top: 1px"> Name<span class="caret"></span></span>');
            $('#tpLegendCol2').html('<span class="tpLegendHover" title="click to sort by frequency"> Frequency<span class="caret"></span></span>');
        }
        else {
            $('#tpLegendCol1').html('<span title="select all checkboxes below" id="tpLegendClear">&#9745;</span> Range<span');
            $('#tpLegendCol2').html('Frequency');
        }
        activateTooltip("#tpLegendClear");
        activateTooltip(".tpLegendHover");
    }

    function updateLegendGrandCheckbox() {
        /* update the "uncheck all" checkboxes in the legend:
         * If all cells are selected */
        var checkbox = $("#tpLegendClear");
        if (gLegend.selectionDirection == "none") {
            gLegend.selectionDirection = "none";
            checkbox.html("&#9746;");
            // from https://stackoverflow.com/questions/9501921/change-twitter-bootstrap-tooltip-content-on-click
            checkbox.attr('title', "unselect all checkboxes below");
            var tip = checkbox.bsTooltip('fixTitle').data('bs.tooltip').$tip;
            if (tip) {
                tip.find('.tooltip-inner')
                .text("unselect all checkboxes below");
            }
        } else if (gLegend.selectionDirection == "all") {
            gLegend.selectionDirection = "all";
            checkbox.html("&#9745;");
            checkbox.attr('title', "select all checkboxes below");
            var tip = checkbox.bsTooltip('fixTitle').data('bs.tooltip').$tip;
            if (tip) {
                tip.find('.tooltip-inner')
                .text("select all checkboxes below");
            }
        } else {
            alert("internal error, gLegend.selectionDirection has an invalid value, please email cells@ucsc.edu");
        }
    }

    function legendSetCheckboxes(status) {
        /* set the legend checkboxes, status can be "none", "invert" or "all". Update the selection and redraw. */
        let els = document.getElementsByClassName("tpLegendCheckbox");

        let rows = gLegend.rows;
        // for "invert" and "notNull": the colors to select and unselect, applied in one pass at the end
        let selColIdxs = [];
        let unselColIdxs = [];
        for (let i=0; i<els.length; i++) {
            let el = els[i];
            var valIdx = parseInt(el.getAttribute("data-value-index"));
            let row = rows[valIdx];
            var valStr = null;

            if (gLegend.type==="meta")
                valStr = gLegend.rows[valIdx].label;

            if (status==="none") {
                //if (el.checked)
                    //renderer.unselectByColor(valIdx);
                el.checked = false;
                row.isChecked = false;
            }
            else if (status==="all") {
                //if (!el.checked)
                    //renderer.selectByColor(valIdx);
                el.checked = true;
                row.isChecked = true;
            }
            else if (status==="invert") {
                if (!el.checked) {
                    el.checked = true;
                    selColIdxs.push(valIdx);
                    row.isChecked = true;
                }
                else {
                    el.checked = false;
                    row.isChecked = false;
                    unselColIdxs.push(valIdx);
                }
            }
            else if (status==="notNull") {
                if ((i===0 && valStr===null) || (valStr!==null && likeEmptyString(valStr))) {
                    el.checked = false;
                    row.isChecked = false;
                    unselColIdxs.push(valIdx);
                }
                else {
                    el.checked = true;
                    row.isChecked = true;
                    selColIdxs.push(valIdx);
                }
            }
        }
        // MUCH faster this way: do not operate on clusters, operate on all cells
        if (status==="all")
            renderer.selectVisible();
        if (status==="none")
            renderer.selectClear();
        if (status==="invert" || status==="notNull")
            renderer.setByColors(selColIdxs, unselColIdxs);

        renderer.drawDots();
    }

    function legendColorOnlyChecked(ev) {
        /* re-assign colors from palette, for only checked rows. Or reset all colors. */

        if (gLegend.isColorOnlyChecked===undefined || gLegend.isColorOnlyChecked===false) {
            // make a new palette and assign to checked legend rows, otherwise grey
            let rows = gLegend.rows;
            let checkedCount = 0;
            for (let rowIdx=0; rowIdx<rows.length; rowIdx++) {
                let row = rows[rowIdx];
                if (row.isChecked) {
                    checkedCount++;
                    row.orderKey = -1;
                }
            }

            if (checkedCount===0) {
                alert("No entries selected. Select a few entries in the legend with the checkboxes, then click this button again.");
                return;
            }
                
            let pal = makeColorPalette(gLegend.palName, checkedCount);

            let palIdx = 0;
            for (let rowIdx=0; rowIdx<rows.length; rowIdx++) {
                let row = rows[rowIdx];
                if (row.isChecked) {
                    row.color = pal[palIdx];
                    palIdx++;
                }
                else
                    row.color = cNullColor;
            }
            gLegend.isColorOnlyChecked = true;
            legendSort("orderKey");

        } else {
            // reset the colors and uncheck all checkboxes
            legendRemoveManualColors(gLegend);
            //legendSetPalette(gLegend, gLegend.palName);
            legendSetCheckboxes("none");
            gLegend.isColorOnlyChecked = false;
        }

        let colors = legendGetColors(gLegend.rows);
        renderer.setColors(colors);
        renderer.drawDots();

        buildLegendBar();
    }

    function onLegendClearClick(ev) {
        /* unselect all checkboxes in the legend and clear the selection */
        if (gLegend.selectionDirection == "all") {
            $(".tpLegendCheckbox").prop('checked', true);
            legendSetCheckboxes("all");
            gLegend.selectionDirection = "none";
        } else {
            $(".tpLegendCheckbox").prop('checked', false);
            onSelectNoneClick();
            gLegend.selectionDirection = "all";
        }
        updateLegendGrandCheckbox();
        ev.stopPropagation();
    }

    function onLegendApplyLimitsClick(ev) {
        /* user clicked the apply button: apply limits to the plot and redraw */
        makeLegendExpr(gLegend.geneSym, gLegend.titleHover, binInfo, exprArr, decArr);
    }

    function onLegendExportClick(ev) {
        /* export the legend to a tsv file */
        var lines = [ ["Label", "Long_Label", "Color", "Cell_Count", "Frequency"].join("\t") ] ;
        var rows = gLegend.rows;
        var sum = 0;

        // this code was copied from buildLegend -> refactor one day
        // it's also in the SVG drawing code in maxPLot.js
        for (var i = 0; i < rows.length; i++) {
            let count = rows[i].count;
            sum += count;
        }

        for (i = 0; i < rows.length; i++) {
            var row = rows[i];
            var colorHex = row.color; // manual color
            if (colorHex===null)
                colorHex = row.defColor; // default color
            // this was copied from cellbrowser:buildLegend - refactor soon
            var label = row.label;
            var longLabel = row.longLabel;
            let count = row.count;
            var freq  = 100*count/sum;
            label = label.replace("&ndash;", "-");
            var rowLine = [ sheetText(label), sheetText(longLabel), "#"+colorHex.toUpperCase(), count, freq].join("\t");
            lines.push( rowLine );
        }
        
        var blob = new Blob([lines.join("\n")], {type: "text/plain;charset=utf-8"});
        saveAs(blob, "plotLegend.tsv");
    }

    function setLegendDatalist(names) {
        /* replace datalist options with the given array of perturbation name strings */
        var dl = document.getElementById("tpValueList");
        if (!dl) return;
        dl.innerHTML = "";
        var frag = document.createDocumentFragment();
        for (var i = 0; i < names.length; i++) {
            var opt = document.createElement("option");
            opt.value = names[i];
            frag.appendChild(opt);
        }
        dl.appendChild(frag);
    }

    function onLegendSearch() {
        /* filter legend rows by label text as user types */
        var query = $('#tpValueSearch').val().trim().toLowerCase();
        var rows = document.querySelectorAll('#tpLegendRows .tpLegend');
        rows.forEach(function(row) {
            var label = row.querySelector('.tpLegendLabel');
            if (!label) return;
            var text = label.textContent.toLowerCase();
            row.style.display = (query === '' || text.indexOf(query) !== -1) ? '' : 'none';
        });
    }

    function onLegendCheckboxClick(ev) {
        /* user clicked the small checkboxes in the legend */
        var valIdx = parseInt(ev.target.getAttribute("data-value-index")); // index of this value in original array (before sort)
        var rowIdx = parseInt(ev.target.id.split("_")[1]); // index of this row in the current legend (after sorting)

        let isChecked = null
        if (ev.target.checked) {
            renderer.selectByColor(valIdx);
            isChecked = true;
            gLegend.isColorOnlyChecked=false;
            $("#tpLegendColorChecked").text("Recolor checked values");
        } else {
            //ev.target.checked = false; // why is this necessary?
            renderer.unselectByColor(valIdx);
            isChecked = false;
        }
        ev.target.checked = isChecked;
        gLegend.rows[rowIdx].isChecked = isChecked;
        renderer.drawDots();
    }

    function buildMinMaxPart(htmls) {
        /* create the min/max and apply/reset buttons */
        htmls.push("<div>");
        htmls.push("<table style='margin: 4px; margin-top: 6px'>");
        htmls.push("<tr>");
        htmls.push("<td><label for='exprMin'>Min:</label></td>");
        htmls.push("<td><input name='exprMin' size='8' type='text'></td>");
        htmls.push("<td><button id='tpExprLimitApply' style='border-radius: 4px; margin-left: 4px; padding: 3px 6px 3px 6px' class='ui-button'>Apply</button></td>");
        htmls.push("</tr>");

        htmls.push("<tr>");
        htmls.push("<td><label for='exprMax'>Max:</label></td>");
        htmls.push("<td><input name='exprMax' size='8' type='text'></td>");
        htmls.push("<td><button id='tpExprLimitClear' style='border-radius: 4px; margin-left: 4px; padding: 3px 6px 3px 6px' class='ui-button'>Clear</button></td>");
        htmls.push("</tr>");
        htmls.push("</table>");
        htmls.push("</div>");
    }


    function countLeadingZerosAfterDecimal(number) {
        // Convert number to string
        let numStr = number.toString();

        // Find the index of the decimal point
        let decimalIndex = numStr.indexOf('.');

        // If there is no decimal point, return 0
        if (decimalIndex === -1) {
            return 0;
        }

        // Iterate over characters after the decimal point
        let count = 0;
        for (let i = decimalIndex + 1; i < numStr.length; i++) {
            // If the character is '0', increment count
            if (numStr[i] === '0') {
                count++;
            } else {
                // If a non-zero digit is encountered, break the loop
                break;
            }
        }

        return count;
    }

    function buildLegendBar() {
    /* draws current legend as specified by gLegend.rows
     * */
       if (db.conf.coords.length===0) 
            return;
        if (gLegend.rows===undefined)
            return;

        $('#tpLegendContent').empty(); // simpler in jquery
        gLegend.div = $('#tpLegendContent')[0];

        var htmls = [];

        var colors = [];
        var rows = gLegend.rows;

        var legTitle = gLegend.title;
        var subTitle = gLegend.subTitle;

        htmls.push('<span id="tpLegendTitle" title="' +gLegend.titleHover+'">'+legTitle+"</span>");
        if (subTitle && subTitle!==legTitle)
            htmls.push('<div id="tpLegendSubTitle" >'+subTitle+"</div>");

        htmls.push('<div class="tpHint">Click buttons to select '+gSampleDesc+'s</small></div>');
        htmls.push("<small><button id='tpLegendAll'>All</button>");
        htmls.push("<button id='tpLegendNone'>None</button>");
        htmls.push("<button id='tpLegendInvert'>Invert</button>");
        // "> 0" only makes sense for expression values
        if (gLegend.type==="expr")
            htmls.push("<button id='tpLegendNotNull'>&gt; 0</button>");
        htmls.push("</small>");

        let buttonText = "Recolor checked values";
        if (gLegend.isColorOnlyChecked===true) {
            buttonText = "Reset colors";
        } 

        htmls.push("<button id='tpLegendColorChecked'>"+buttonText+"</button></small>");

        htmls.push("</div>"); // title

        if (gLegend.type === "meta" && gLegend.metaInfo && gLegend.metaInfo.type === "enum") {
            htmls.push('<div id="tpValueFilter" style="margin-top:6px;margin-bottom:3px">');
            htmls.push('<div style="font-size:11px;font-weight:bold;color:#555;margin-bottom:3px">Filter by value:</div>');
            htmls.push('<input type="text" id="tpValueSearch" autocomplete="off" '+
                       'placeholder="Search..." '+
                       'style="width:100%;box-sizing:border-box;font-size:12px;padding:2px 4px"/>');
            htmls.push('</div>');
        }

        htmls.push('<div id="tpLegendHeader"><span id="tpLegendCol1"></span><span id="tpLegendCol2"></span></div>');
        htmls.push('<div id="tpLegendRows">');

        // get the sum of all, to calculate frequency
        var sum = 0;
        for (var i = 0; i < rows.length; i++) {
            let count = rows[i].count;
            sum += count;
        }

        for (i = 0; i < rows.length; i++) {
            var row = rows[i];
            var colorHex = row.color; // manual color
            if (colorHex===null)
                colorHex = row.defColor; // default color

            var label = row.label;
            var longLabel = row.longLabel;

            let count = row.count;
            var valueIndex = row.intKey;
            var freq  = 100*count/sum;

            if (count===0) // never output categories with 0 count.
                continue;

            var labelClass = "tpLegendLabel";

            label = label.replace(/_/g, " ").replace(/'/g, "&#39;").trim();

            if (longLabel)
                longLabel = longLabel.replace(/_/g, " ").trim();

            if (likeEmptyString(label)) {
                labelClass += " tpGrey";
            }
            label = stringEmptyLabel(label);

            colors.push([i, colorHex]); // save for later

            var mouseOver = "";
            // only show the full value on mouse over if the label is long, "" suppresses mouse over
            if (longLabel && longLabel!=label)
                mouseOver = longLabel;
            else {
                if (label.length > 20)
                    mouseOver = label;
            }

            var classStr = "tpLegend";
            var line = "<div id='tpLegend_" +valueIndex+ "' class='" +classStr+ "'>";
            htmls.push(line);

            let checkedStr = "";
            if (row.isChecked)
                checkedStr = " checked";

            htmls.push("<input class='tpLegendCheckbox' data-value-index='"+valueIndex+"' "+
                "id='tpLegendCheckbox_"+i+"' type='checkbox'"+checkedStr+">");

            if (gLegend.rows.length < MAXCOLPICK)
                htmls.push("<input class='tpColorPicker' id='tpLegendColorPicker_"+i+"' />");
            else
                htmls.push("<div title='Cannot change color manually - too many legend entries' style='display: inline-block; background-color: #"+colorHex+"; width:14px; height:14px; margin-right: 3px' class='' id='tpLegendColor"+i+"'>&nbsp;</div>");

            htmls.push("<span class='"+labelClass+"' id='tpLegendLabel_"+i+"' data-intkey='"+valueIndex+"' data-placement='auto top' title='"+mouseOver+"'>");
            htmls.push(label);
            htmls.push("</span>");
            var prec = 1;
            if (freq<1)
                //prec = minPrec;
                prec = 1+countLeadingZerosAfterDecimal(freq) // one more digit than the smallest frequency

            htmls.push("<span class='tpLegendCount' title='"+count+" of "+sum+"'>"+freq.toFixed(prec)+"%</span>");

            htmls.push("</div>");
        }
        htmls.push('</div>'); // tpLegendRows

        htmls.push('<button id="tpExpColorButton" style="margin-top: 3px; line-height:9x">Export Legend</button>'); 
        // a custom annotation field (made with Name selection or imported) can be edited in the manager dialog
        if (gLegend.metaInfo && gLegend.metaInfo.isCustom)
            htmls.push('<br><button id="tpLegendAnnotMgr" style="margin-top: 3px; white-space: nowrap" title="Open the Custom Annotations dialog: import, export, share or delete custom annotation fields">Manage annotations...</button>');

        // add the div where the violin plot will later be shown
        htmls.push("<div id='tpViolin' style='padding-top:8px;padding-bottom:8px'>");
        htmls.push("<canvas style='display:block;width:100%;height:220px' id='tpViolinCanvas'></canvas>");
        htmls.push("</div>"); // violin

        var htmlStr = htmls.join("");
        $('#tpLegendContent').append(htmlStr);

        setLegendHeaders(gLegend.rowType);

        // tpLegendContent has to go only up to the bottom of the screen.
        // This is done again in resizeDivs()
        // I have not found a way to do this in CSS...
        $("#tpLegendBar").css("height", (window.innerHeight - $('#tpLegendBar').offset().top)+"px");

        activateTooltip("#tpResetColors");
        activateTooltip("#tpSortBy");

        $("#tpLegendCol1").click( onSortByClick );
        $("#tpLegendCol2").click( onSortByClick );

        let checkEls = document.getElementsByClassName("tpLegendCheckbox");
        for (let i = 0; i < checkEls.length; i++) {
            checkEls[i].addEventListener("change", onLegendCheckboxClick);
        }

        $("#tpLegendClear").click( onLegendClearClick );
        $("#tpExprLimitApply").click( onLegendApplyLimitsClick );
        $("#tpExpColorButton").click( onLegendExportClick );
        $("#tpLegendAnnotMgr").click( onCustomAnnotationsManagerClick );

        $("#tpLegendNone").click( function() { legendSetCheckboxes("none"); } );
        $("#tpLegendAll").click( function() { legendSetCheckboxes("all"); } );
        $("#tpLegendInvert").click( function() { legendSetCheckboxes("invert"); } );
        $("#tpLegendNotNull").click( function() { legendSetCheckboxes("notNull"); } );
        $("#tpLegendColorChecked").click( function(ev) { legendColorOnlyChecked(ev); } );

        if (gLegend.type === "meta" && gLegend.metaInfo && gLegend.metaInfo.type === "enum") {
            $('#tpValueSearch').val('');
            $('#tpValueSearch').on('input', onLegendSearch);

            var legendMetaInfo = gLegend.metaInfo;
            gAllLegendValues = [];

            function populateDatalist(arr, mi) {
                var dl = document.getElementById("tpValueList");
                if (!dl) return;
                var valCounts = mi.valCounts;
                var sorted = valCounts.slice().sort(function(a, b) {
                    return a[0].toLowerCase().localeCompare(b[0].toLowerCase());
                });
                gAllLegendValues = sorted.map(function(v) { return v[0]; });
                setLegendDatalist(gAllLegendValues);
            }

            if (legendMetaInfo.valCounts) {
                populateDatalist(null, legendMetaInfo);
            } else {
                db.loadMetaVec(legendMetaInfo, populateDatalist);
            }
        }

        $('.tpLegendLabel').on("mouseup", onLegendLabelClick ); // clicking the legend should have the same effect as clicking the checkbox
        // hovering over a legend row has the same effect as hovering over the cluster label in the plot
        $('#tpLegendRows .tpLegend').on("mouseenter", onLegendHover );
        $('#tpLegendRows').on("mouseleave", onLegendLeave );
        //$('.tpLegendLabel').attr( "title", "Click to select samples with this value. Shift click to select multiple values.");
        activateTooltip(".tpLegendLabel");
        activateTooltip(".tpLegendCount");

        // setup the right-click menu for custom annotation values
        $.contextMenu('destroy', '.tpLegend');
        $.contextMenu({
            selector: ".tpLegend",
            build: function($trigger, e) {
                if (!gLegend.metaInfo || !gLegend.metaInfo.isCustom) return false;
                var intKey = parseInt($trigger[0].id.split("_")[1]);
                if (intKey === 0) return false; // no actions on "No annotation"
                var metaInfo = gLegend.metaInfo;
                var items = {};
                items["rename"] = {name: "Rename this value"};
                items["delete"] = {name: "Delete this value (reassign to 'No annotation')"};
                var otherItems = {};
                var hasOthers = false;
                for (var i = 1; i < metaInfo.valCounts.length; i++) {
                    if (i === intKey || metaInfo.valCounts[i][1] === 0) continue;
                    otherItems["reassign_"+i] = {name: metaInfo.valCounts[i][0]};
                    hasOthers = true;
                }
                if (hasOthers)
                    items["reassign"] = {name: "Reassign cells to", items: otherItems};
                return {items: items, className: 'contextmenu-customwidth', callback: onLegendValueRightClick};
            }
        });

        // double-click a legend label to rename a custom annotation value
        $('.tpLegendLabel').on("dblclick", function() {
            if (!gLegend.metaInfo || !gLegend.metaInfo.isCustom) return;
            var intKey = parseInt($(this).data('intkey'));
            if (intKey === 0) return;
            renameAnnotationValue(intKey);
        });

        // activate the color pickers
        for (let i = 0; i < colors.length; i++) {
            var colInfo = colors[i];
            var rowIdx = colInfo[0];
            var hexCode = colInfo[1];

            var opt = {
                hideAfterPaletteSelect : true,
                color : hexCode,
                showPalette: true,
                allowEmpty : true,
                showInput: true,
                preferredFormat: "hex",
                change: onColorPickerChange
                }
            if (gLegend.rows.length < MAXCOLPICK)
                $("#tpLegendColorPicker_"+rowIdx).spectrum(opt);
        }

        buildViolinPlot();

        // Differential expression: add A/B assignment affordances to the rows
        // while the builder is open (§2). No-op otherwise.
        if (typeof gDe !== "undefined" && gDe.active)
            deAugmentLegend();
    }

    function onLegendValueRightClick(key, options) {
        var intKey = parseInt(options.$trigger[0].id.split("_")[1]);
        if (key === "rename") {
            renameAnnotationValue(intKey);
        } else if (key === "delete") {
            deleteAnnotationValue(intKey);
        } else if (key.indexOf("reassign_") === 0) {
            var toIntKey = parseInt(key.split("_")[1]);
            reassignAnnotationValue(intKey, toIntKey);
        }
    }

    function renameAnnotationValue(intKey, metaInfo) {
        if (!metaInfo) metaInfo = gLegend.metaInfo;
        var oldName = metaInfo.ui.shortLabels[intKey];
        var htmls = [];
        htmls.push('<p><b>New name:</b><br>');
        htmls.push('<input class="tpDialogInput" id="tpRenameVal" type="text" value="'+oldName+'">');
        htmls.push('</p>');
        var buttons = [{text:"OK", click: function() {
            var newName = $('#tpRenameVal').val().trim();
            if (!newName) return;
            metaInfo.ui.shortLabels[intKey] = newName;
            metaInfo.valCounts[intKey][0] = newName;
            saveCustomFieldsToStorage();
            $(this).dialog("close");
            colorByMetaField(metaInfo.name);
        }}];
        showDialogBox(htmls, 'Rename "'+oldName+'"', {showClose:true, height:200, width:400, buttons:buttons});
        $('#tpRenameVal').focus().select();
    }

    function deleteAnnotationValue(intKey, metaInfo) {
        if (!metaInfo) metaInfo = gLegend.metaInfo;
        var arr = metaInfo.arr;
        var deletedCount = 0;
        for (var i = 0; i < arr.length; i++) {
            if (arr[i] === intKey) {
                arr[i] = 0;
                deletedCount++;
            }
        }
        metaInfo.valCounts[0][1] += deletedCount;
        metaInfo.valCounts[intKey][1] = 0;
        saveCustomFieldsToStorage();
        db.metaHist[metaInfo.name] = null;
        colorByMetaField(metaInfo.name);
    }

    function reassignAnnotationValue(fromIntKey, toIntKey, metaInfo) {
        if (!metaInfo) metaInfo = gLegend.metaInfo;
        var arr = metaInfo.arr;
        var movedCount = 0;
        for (var i = 0; i < arr.length; i++) {
            if (arr[i] === fromIntKey) {
                arr[i] = toIntKey;
                movedCount++;
            }
        }
        metaInfo.valCounts[toIntKey][1] += movedCount;
        metaInfo.valCounts[fromIntKey][1] = 0;
        saveCustomFieldsToStorage();
        db.metaHist[metaInfo.name] = null;
        colorByMetaField(metaInfo.name);
    }

    function onColorPickerChange(color, ev) {
        /* called when user manually selects a color in the legend with the color picker */
        if(DEBUG) console.log(ev);
        /* jshint validthis: true */
        var valueIdx = parseInt(this.id.split("_")[1]);
        var rows = gLegend.rows;
        var clickedRow = rows[valueIdx];
        var oldColorHex = clickedRow.color;
        var defColorHex = clickedRow.defColor;
        var valueKey = clickedRow.strKey;
        if (valueKey==="")
            valueKey="_EMPTY_";

        /* jshint validthis: true */
        var newCol = $(this).spectrum('get');

        var newColHex = "";
        if (newCol===null)
            newColHex = oldColorHex; // if user clicked abort, revert to default color
        else
            newColHex = newCol.toHex();
        clickedRow.color = newColHex;

        // save color to cart if necessary
        saveToUrl(COL_PREFIX+valueKey, newColHex, defColorHex);

        var colors = legendGetColors(gLegend.rows);
        renderer.setColors(colors);
        renderer.drawDots();
    }

    function updateGeneTableColors(cellIds) {
    /* change the colors of the gene table to reflect the expression of cellIds */
        var quickGenes = db.conf.quickGenes;
        if (quickGenes===undefined)
            return;

        if (cellIds===null)
            cellIds = [];

        var pal = makeColorPalette(datasetGradPalette, exprBinCount);
        pal[0] = cNullColor; // this is hacky, but we don't want to color a table in beige if the values are 0

        //if(DEBUG) console.time("avgCalc");
        for (var i=0; i<quickGenes.length; i++) {
            var sym = quickGenes[i][0];
            //if(DEBUG) console.log("updating colors of "+sym+" for "+cellIds.length+" cells");
            var geneExpr = db.quickExpr[sym];
            if (geneExpr===undefined) { // if any gene is not loaded yet, just quit
                if(DEBUG) console.log(sym+" is not loaded yet, not updating expr table colors");
                return;
            }
            var vec = geneExpr[0];
            var binInfo = geneExpr[1];
            var sum = 0;

            var avg = 0;
            if (cellIds!==null && cellIds.length!==0) {
                for (var ci=0; ci<cellIds.length; ci++) {
                    sum += vec[cellIds[ci]];
                }
                avg = Math.round(sum / cellIds.length);
            }
            var color = pal[avg];
	    var fontColor = "#333333";
	    if (isDark(color))
		fontColor = "white";
            $("#tpGeneBarCell_"+onlyAlphaNum(sym)).css({"background-color": "#"+color, "color" : fontColor});
        }
        //if(DEBUG) console.timeEnd("avgCalc");
    }

    function makeFieldHistogram(metaInfo, selCellIds, metaVec) {
        /* count the values in metaInfo and return a sorted array of [count, fraction, valIndex] */
        let cellCount = selCellIds.length;
        if (!metaInfo.ui.shortLabels && (metaInfo.type === "float" || metaInfo.type === "int")) {
            // it's a numeric field, so let's create the labels now, they are derived from the bins
            let shortLabels = [];
            for (let bin of metaInfo.binInfo)
                shortLabels.push(labelForBinMinMax(bin[0], bin[1])); // 0,1 is min,max of the bin
            metaInfo.ui.shortLabels = shortLabels;
        }

        var metaCounts = {};
        // make an object with value -> count in the cells
        for (var i = 0; i < cellCount; i++) {
            var cellId = selCellIds[i];
            var metaVal = metaVec[cellId];
            metaCounts[metaVal] = 1 + (metaCounts[metaVal] || 0);
        }
        var categories = metaInfo.binInfo;
        var catCountIdx = 2;
        if (categories === undefined) {
            categories = metaInfo.valCounts;
            catCountIdx = 1;
        }

        // convert the object to an array (count, percent, value) and sort it by count
        var histoList = [];
        for (var key in metaCounts) {
            let intKey = parseInt(key);
            let count = metaCounts[key];
            let frac = (count / cellCount);
            let fracOfCategory;
            if (categories) {
                let catCellCount = categories[intKey][catCountIdx];
                fracOfCategory = count / catCellCount;
            }
            histoList.push([count, frac, intKey, fracOfCategory]);
        }
        if (metaInfo.type !== "float" && metaInfo.type !== "int") {
            histoList = histoList.sort(function (a, b) { return b[0] - a[0]; }); // reverse-sort by count
        }
        return histoList;
    }

    function updateMetaBarManyCells(cellIds) {
    /* update the meta fields on the left to reflect/summarize a list of cellIds */
        var metaFieldInfos = db.getMetaFields();
        var cellCount = cellIds.length;

        if (db.allMeta===undefined) {
            alert("The meta information has not been loaded yet. Please wait and try again in a few seconds.");
            return;
        }

        $('#tpMetaTitle').text("Meta data of "+cellCount+" "+gSampleDesc+"s");

        // for every field...
        var metaHist = {};
        for (var metaIdx = 0; metaIdx < metaFieldInfos.length; metaIdx++) {
            var metaInfo = metaFieldInfos[metaIdx];

            var metaVec = [];
            if (metaInfo.isCustom)
                metaVec = metaInfo.arr;
            else
                metaVec = db.allMeta[metaInfo.name];

            if (metaVec===undefined) {
                var metaMsg = null;
                if (metaInfo.type!=="uniqueString") {
                    if(DEBUG) console.log("cellBrowser.js:updateMetaBarManyCells - could not find meta info");
                    // metaMsg = "(still loading - please wait and retry)";
                    metaMsg = "";
                }
                else
                    metaMsg = "(unique identifier field)";
                $('#tpMeta_'+metaIdx).html(metaMsg);
                continue;
            }

            var histoList = makeFieldHistogram(metaInfo, cellIds, metaVec); // reverse-sort by count
            metaHist[metaInfo.name] = histoList;

            // make a quick list of the top values for the sparklines, ignore the rest
            var countList = [];
            var otherCount = 0;
            for (let i=0; i < histoList.length; i++) {
                let count = histoList[i][0];
                if (i<SPARKHISTOCOUNT)
                    countList.push(count);
                else
                    otherCount+=count;
            }
            if (otherCount!==0)
                countList.push(otherCount);

            // update the UI

            var topCount = histoList[0][0];
            var topPerc  = histoList[0][1];
            var topVal   = metaInfo.ui.shortLabels[histoList[0][2]];
            var percStr = (100*topPerc).toFixed(1)+"%";

            if (topVal.length > 14)
                topVal = topVal.substring(0, 14)+"...";

            var label = "";
            if (histoList.length === 1) {
                label = topVal;
            } else {
                // numeric type, calculate mean and sd
                if (metaInfo.origVals && (metaInfo.type === "float" || metaInfo.type === "int")) {
                    var sum = 0;
                    for (var i = 0, I = cellIds.length; i < I; i++) {
                        sum += metaInfo.origVals[cellIds[i]];
                    }
                    var mean = sum / cellIds.length;
                    sum = 0;
                    for (i = 0, I = cellIds.length; i < I; i++) {
                        sum += (metaInfo.origVals[cellIds[i]] - mean)**2;
                    }
                    var sd = Math.sqrt(sum / cellIds.length);
                    label = "<span class='tpMetaMultiVal'>mean = " + mean.toFixed(2) + "; sd = " + sd.toFixed(2) + "</span>";
                } else {
                    if (histoList[0][0] === 1) {
                        label = "<span class='tpMetaMultiVal'>" + histoList.length + " unique values</span>";
                    } else {
                        label = "<span class='tpMetaMultiVal'>" + percStr + " " +topVal+"</span>";
                    }
                }
            }

            $('#tpMeta_' + metaIdx).html(label);
        }
        db.metaHist = metaHist;
    }

    function clearMetaAndGene() {
        /* called when user hovers over nothing - clear the meta and gene field field info, hide the tooltip */
        if (db===null) // users moved the mouse while the db is still loading
            return;

        $(".tpMetaValue").html("");

        var fieldCount = db.getMetaFields();
        for (let metaInfo of db.getMetaFields()) {
            $('#tpMeta_'+metaInfo.name).attr('title', "").html("");
        }
        $('#tpMetaNote').hide();
        updateGeneTableColors(null);
    }

    function updateMetaBarCustomFields(cellId) {
        /* update custom meta fields with custom data */
        var allFields = db.getMetaFields();
        for (var i = 0; i < allFields.length; i++) {
            var metaInfo = allFields[i];
            if (!metaInfo.isCustom) continue;
            var intVal = metaInfo.arr[cellId];
            var strVal = metaInfo.ui.shortLabels[intVal];
            $('#tpMeta_'+i).html(strVal);
        }
    }

    function updateMetaBarOneCell(cellInfo, otherCellCount) {
        /* update the meta bar with meta data from a single cellId */
        $('#tpMetaTitle').text(METABOXTITLE);

        let customCount = getCustomFields().length;

        let fieldInfos = db.getMetaFields();

        for (var i = 0; i < cellInfo.length; i++) {
            var fieldValue = cellInfo[i];
            let metaIdx = i + customCount;
            let metaInfo = fieldInfos[metaIdx];
            if (metaInfo === undefined) break; // meta.tsv has more fields than conf; stop here

            if (i===0) {
                //changeUrl({"cell":fieldValue});
                if (db.traces)
                    plotTrace(fieldValue);
            }

            let rowDiv = $('#tpMeta_'+metaIdx);
            if (fieldValue.startsWith("http") && fieldValue.endsWith(".png")) {
                rowDiv.css('height', "40px");
                rowDiv.html("<img src='"+fieldValue+"'></img>");
            } else
                rowDiv.html(fieldValue);
            rowDiv.attr('title', fieldValue);
            rowDiv.attr('data-one-cell', '1');
            gMeta.rows.push( { field : metaInfo.label, value : fieldValue } );
        }
        gMeta.mode="single";

        if (otherCellCount===0)
            $("#tpMetaNote").hide();
        else {
            $("#tpMetaNote").html("...and "+(otherCellCount)+" other "+gSampleDesc+"s underneath");
            $("#tpMetaNote").show();
        }
    }

    function clearSelectionState() {
        /* clear URL variable with select state, called when user clicks cells or unselects them */
        delState("select");
        delState("cell");

        $("#tpHoverHint").show();
        $("#tpSelectHint").hide();

        // clear all checkboxes in the legend
        $(".tpLegendLabel").removeClass("tpLegendSelect");
        $(".tpLegendCheckbox").prop('checked', false);
    }

    function onCellClickOrHover (cellIds, ev) { /* user clicks onto a circle with the mouse or hovers over one.
         * ev is undefined if not a click. cellIds is none if click was on empty background. */

        // do nothing if only hover but something is already selected
        var selCells = renderer.getSelection();
        if (ev===undefined && selCells.length!==0) {
            $("#tpHoverHint").hide();
            $("#tpSelectHint").show();
            return;
            }

        $("#tpHoverHint").show();
        $("#tpSelectHint").hide();

        if (cellIds===null || cellIds.length===0) {
            clearMetaAndGene();
            clearSelectionState();
        } else {
            var cellId = cellIds[0];
            var cellCountBelow = cellIds.length-1;
            updateMetaBarCustomFields(cellId);
            db.loadMetaForCell(cellId, function(ci) { updateMetaBarOneCell(ci, cellCountBelow);}, onProgress);
        }

        updateGeneTableColors(cellIds);

        if (ev===undefined) {
            db.metaHist = null;
        } else {
            // it was a click -> we have at least one cell ID
            let cellId = cellIds[0];
            if (!ev.shiftKey && !ev.ctrlKey && !ev.metaKey)
                renderer.selectClear();
            clearSelectionState();
            renderer.selectAdd(cellId);
            renderer.drawDots();
            event.stopPropagation();
        }
    }

    function showTooltip(x, y, labelStr) {
        /* suppress tooltip whenever any dialog or overlay panel is open */
        if ($("#tpDialog").is(":visible") || $("#tpExprView").is(":visible")) return;
        $("#tpTooltip").css({
            "display":"block",
            "left" : x,
            "top" : y,
            "z-index" : "10000019"
           }).html(labelStr);
    }

    function hideTooltip() {
        $("#tpTooltip").hide();
    }

    function onLineHover(lineLabel, ev) {
        if (lineLabel===null)
            hideTooltip();
        else
            showTooltip(ev.clientX+15, ev.clientY, lineLabel);
    }

    function legendHighlightRow(legendRowIdx, doScroll) {
        // highlight the legend
        let legQuery = "#tpLegend_"+legendRowIdx;
        $(".tpLegendHl").removeClass("tpLegendHl");
        let newRow = $(legQuery).addClass("tpLegendHl")[0];
        if (newRow && doScroll) {
           const childRect = newRow.getBoundingClientRect();
           const containerEl = document.getElementById("tpLegendContent");
           const containerRect = containerEl.getBoundingClientRect();
           const offset = childRect.top - containerRect.top + containerEl.scrollTop;
           containerEl.scrollTo({ top: offset});
        }
    }

    function drawAndFattenCluster(clusterName, doScroll, intKeyOverride) {
    /* highlight one of the clusters and redraw */

        let legendRowIdx = (intKeyOverride !== undefined) ? intKeyOverride : legendLabelGetIntKey(gLegend, clusterName);

        renderer.fatIdx = legendRowIdx;
        renderer.bindLayers();
        renderer.drawDots();

        legendHighlightRow(legendRowIdx, doScroll);
    }

    function resetFattening() {
    /* remove the highlighted cluster */
        if (renderer.fatIdx!==null) {
            $(".tpLegendHl").removeClass("tpLegendHl");
            renderer.fatIdx = null;
            renderer.bindLayers();
            renderer.drawDots();
        }
    }

function onClusterNameHover(clusterName, nameIdx, ev, isLegend, doScroll, intKeyOverride) {
        /* user hovers over cluster label */
        /* doHighlight can be undefined, which means true = called from onHoverLabel */
        // when called from the maxPlot interface = mouse is over label = scroll the legend to the right place
        if (doScroll===undefined)
            doScroll = true;

        var labelLines = [clusterName];
        // a legend row already shows its name and percentage, so on the legend the box is only
        // worth showing if it has something more: a long name, top markers or a cluster image
        var hasExtraInfo = false;

        var labelField = renderer.getLabelField();
        var metaInfo = db.findMetaInfo(labelField);
        if (!metaInfo) return;

        // how many cells this cluster holds, and what share of the dataset that is.
        // Same source and precision rule as the legend's frequency column, so the
        // two always agree.
        // The legend shows "IN_CGE" as "IN CGE", and a legend hover passes that displayed text, so
        // find its row by the value index instead, when we have one, and use the real value below.
        var origName = clusterName;
        var countLine = null;
        if (gLegend && gLegend.rows) {
            let total = 0, myCount = null;
            for (let r = 0; r < gLegend.rows.length; r++) {
                let row = gLegend.rows[r];
                total += row.count;
                if (intKeyOverride!==undefined ? row.intKey===intKeyOverride : row.label===clusterName) {
                    myCount = row.count;
                    origName = row.label;
                }
            }
            if (myCount !== null && total > 0) {
                let pct = (myCount / total) * 100;
                let prec = (pct < 1) ? 1 + countLeadingZerosAfterDecimal(pct) : 1;
                // the legend row next to the box shows the rounded share, so give the exact count there
                let countStr = isLegend ? myCount.toLocaleString('en-US') : prettyNumber(myCount);
                countLine = countStr + " " + gSampleDesc + "s (" + pct.toFixed(prec) + "%)";
            }
        }

        var longLabels = metaInfo.ui.longLabels;
        if (longLabels) {
            for (let i=0; i<longLabels.length; i++) {
                let shortLabel = metaInfo.ui.shortLabels[i];
                let longLabel = longLabels[i];
                if (origName===shortLabel && longLabel!==shortLabel) {
                    labelLines.push(longLabels[i]);
                    hasExtraInfo = true;
                    break;
                }
            }
        }
        if (countLine)
            labelLines.push(countLine);

        // The markers belong to db.conf.labelField. A legend hover is about the field the legend
        // shows, which can differ from the plot's label field, and two fields can share values
        // like "3", so check the legend's field there, not the label field.
        var hoverField = labelField;
        if (isLegend)
            hoverField = (gLegend && gLegend.type==="meta" && gLegend.metaInfo) ? gLegend.metaInfo.name : null;

        if (hoverField === db.conf.labelField) {
            if (db.conf.topMarkers!==undefined && db.conf.topMarkers[origName]!==undefined) {
                labelLines.push("Top enriched markers: "+db.conf.topMarkers[origName].join(", "));
                hasExtraInfo = true;
            }
            labelLines.push("");

            if (db.conf.markers!==undefined && !isLegend)
                labelLines.push("Click to show full marker gene list.");

            if (db.conf.clusterPngDir!==undefined) {
                var fullPath = cbUtil.joinPaths([db.url, db.conf.clusterPngDir, origName+".png"]);
                labelLines.push("<img src='"+fullPath+"'>");
                hasExtraInfo = true;
            }
        }

        if (!isLegend)
            labelLines.push("Alt/Option-Click to select cells in cluster; Shift-Click to add cluster to selection");
        if (isLegend && !hasExtraInfo)
            hideTooltip(); // it would only repeat the row. Hovering the percentage gives "N of M" already.
        else
            showTooltip(ev.clientX+15, ev.clientY, labelLines.join("<br>"));

        // XX currently, switch off fattening if there is a difference between label/color fields
        let highIdx = null;
        if (isLegend===undefined && (getActiveColorField()!==getActiveLabelField())) {
            // XX cannot do anything when not coloring on the meta field that we are coloring on
        } else {
            //var valIdx = findMetaValIndex(metaInfo, clusterName);
            drawAndFattenCluster(clusterName, doScroll, intKeyOverride);
        }
    }

    function onNoClusterNameHover(ev) {
        hideTooltip();
        resetFattening();
    }

    function sanitizeName(name) {
        /* ported from cellbrowser.py: remove non-alpha, allow underscores */
        var newName = name.replace(/\+/g, "Plus").replace(/-/g, "Minus").replace(/%/g, "Perc");
        var newName = newName.replace(/[^a-zA-Z_0-9+]/g, "");
        return newName;
    }

    function markerSetLabel(str) {
        /* cbImportSeurat writes shortLabel "Seurat Cluster Markers" (see
         * cellbrowser.R). The "Seurat " part says nothing to a user and makes the
         * toolbar button and the dialog tabs needlessly wide, so drop it at
         * display time -- that way already-built datasets are fixed without a
         * rebuild. */
        return String(str || "").replace(/^Seurat /, "");
    }

    function toFileNamePart(str) {
        /* turn a label like "DEG (Wilcoxon)" or a cluster name like
         * "151 TH Prkcd Grin2c Glut" into a filename-safe underscore form */
        return String(str).replace(/[^A-Za-z0-9._-]+/g, "_").replace(/^_+|_+$/g, "");
    }

    function canonMarkerLabel(str) {
        /* Downloads should not inherit each dataset's private wording for what is
         * the same thing. "Cluster Markers", "Cluster-specific markers", "Cluster
         * Marker Genes" and the "Seurat " variants all name their file
         * Cluster_Markers_<cluster>.tsv. Labels that mean something different
         * ("DEG (Wilcoxon)", "Curated Cluster Markers", "markers experimental
         * condition") keep their own wording, because there the label is the only
         * thing telling two downloads apart. Display labels are untouched. */
        var s = markerSetLabel(str).trim();
        // the tool that computed them is not part of what the file is
        s = s.replace(/^(Seurat|Scanpy)\s+/i, "");
        if (/^cluster[\s_-]*(specific)?[\s_-]*markers?(\s+genes)?$/i.test(s))
            return "Cluster Markers";
        return s;
    }

    function makeMarkerFileName(tabLabel, clusterName) {
        /* e.g. "Cluster_Markers_151_TH_Prkcd_Grin2c_Glut.tsv" */
        var parts = [];
        var canon = canonMarkerLabel(tabLabel);
        if (canon)
            parts.push(toFileNamePart(canon));
        parts.push(toFileNamePart(clusterName));
        return parts.join("_")+".tsv";
    }

    // Constant columns a dataset can ask to have prepended to downloaded marker
    // files, keyed by the names allowed in cellbrowser.conf's markerDownloadCols.
    // The header text lives here rather than in each conf so the wording stays
    // the same across datasets.
    var markerDownloadColMakers = {
        "cluster"   : function(ctx) { return ["Cell type", ctx.clusterName]; },
        "cellCount" : function(ctx) {
            return (ctx.cellCount===null) ? null : ["n cells", ctx.cellCount];
        },
        // the three below are provenance: the file name carries them, but that is lost
        // as soon as someone concatenates downloads from several clusters or tabs
        "clusterField" : function(ctx) {
            return ctx.clusterField ? ["Annotation field", ctx.clusterField] : null;
        },
        "markerSet" : function(ctx) {
            return ctx.markerSet ? ["Marker set", ctx.markerSet] : null;
        },
        "dataset"   : function(ctx) {
            return ctx.dataset ? ["Dataset", ctx.dataset] : null;
        }
    };

    function markerDownloadExtraCols(clusterName, clusterField, markerSet) {
        /* Build the constant [header, value] columns for a marker download, from
         * the dataset's markerDownloadCols setting. Unset means none: the
         * downloaded file then matches the table on screen, which is the default
         * because these columns repeat one value down every row. */
        var want = db.conf.markerDownloadCols;
        if (!want || !want.length)
            return [];

        var cellCount = null;
        if (gLegend && gLegend.rows)
            for (var gr = 0; gr < gLegend.rows.length; gr++)
                if (gLegend.rows[gr].label === clusterName) {
                    cellCount = gLegend.rows[gr].count;
                    break;
                }

        var ctx = {
            clusterName  : clusterName,
            cellCount    : cellCount,
            clusterField : clusterField || null,
            markerSet    : markerSet || null,
            dataset      : db.conf.shortLabel || db.name || null
        };

        var cols = [];
        for (var i = 0; i < want.length; i++) {
            var maker = markerDownloadColMakers[want[i]];
            if (!maker) {
                console.log("cellbrowser.conf: unknown markerDownloadCols value '"+
                            want[i]+"', expected one of: "+
                            Object.keys(markerDownloadColMakers).join(", "));
                continue;
            }
            var col = maker(ctx);
            if (col)
                cols.push(col);
        }
        return cols;
    }

    function addConstantColumns(text, extraCols) {
        /* Prepend constant (cluster, cellCount, ...) columns to a TSV string.
         * These are deliberately not stored per-row in the marker files -- they
         * are identical down the whole table and only clutter the dialog -- but
         * a downloaded file needs them to say what it is. */
        if (!extraCols || extraCols.length===0)
            return text;
        var nl = (text.indexOf("\r\n")!==-1) ? "\r\n" : "\n";
        var lines = text.split(nl);
        var heads = extraCols.map(function(c) { return sheetText(c[0]); }).join("\t");
        var vals  = extraCols.map(function(c) { return typeof c[1]==="number" ? c[1] : sheetText(c[1]); }).join("\t");
        var out = [];
        for (var i=0; i<lines.length; i++) {
            if (lines[i]==="") { out.push(lines[i]); continue; }
            out.push((i===0 ? heads : vals) + "\t" + lines[i]);
        }
        return out.join(nl);
    }

    function downloadMarkerTsv(url, fileName, extraCols) {
        /* Marker files are served gzipped without Content-Encoding, so following
         * the plain link hands the user a .gz named after the sanitized cluster.
         * Fetch, gunzip and save it under a descriptive .tsv name instead.
         * extraCols is an optional list of [header, value] constant columns. */
        var req = new XMLHttpRequest();
        req.responseType = "arraybuffer";
        req.addEventListener("load", function(res) {
            if (res.target.status !== 200) {
                alert("Could not download "+url);
                return;
            }
            var data = res.target.response;
            if (url.endsWith(".gz"))
                data = pako.ungzip(data);
            else
                data = new Uint8Array(data);
            if (extraCols && extraCols.length) {
                var txt = new TextDecoder("utf-8").decode(data);
                data = new TextEncoder().encode(addConstantColumns(txt, extraCols));
            }
            var blobUrl = URL.createObjectURL(
                new Blob([data], {type:"text/tab-separated-values"}));
            var a = document.createElement("a");
            a.href = blobUrl;
            a.download = fileName;
            document.body.appendChild(a);
            a.click();
            document.body.removeChild(a);
            setTimeout(function() { URL.revokeObjectURL(blobUrl); }, 1000);
        });
        req.addEventListener("error", function() { alert("Could not download "+url); });
        req.open("GET", url, true);
        req.send();
    }

    function onlyAlphaNum(name) {
        /* only allow alphanumeric characters */
        var newName = name.replace(/[^a-zA-Z0-9+]/g, "");
        return newName;
    }

    function onActRendChange(otherRend) {
        /* called after the user has activated a view with a click */
        renderer.legend = gLegend;
        // move flipbook to the newly active panel
        var prevRend = renderer;
        renderer = otherRend;
        gLegend = otherRend.legend;
        if (mainRenderer) {
            mainRenderer.sliderTarget = otherRend;
            if (mainRenderer.sliderDiv) {
                otherRend.div.appendChild(mainRenderer.sliderDiv);
                mainRenderer.refreshSliderPos(otherRend !== mainRenderer);
            }
        }
        // update flipbook visibility: show on new active panel, hide on old
        if (gLegend.rows && gLegend.rows.length > gFlipbookMin) {
            prevRend.hideFlipbook();
            renderer.showFlipbook();
        }
        let coordIdx = db.findCoordIdx(otherRend.coords.coordInfo.shortLabel);
        chosenSetValue("tpLayoutCombo", coordIdx);
        setLabelDropdown(renderer.getLabelField() ?? null);
        updateLabelHighlight(renderer.getLabelField());
        if (gLegend && gLegend.metaInfo && gLegend.metaInfo.name)
            setColorByDropdown(gLegend.metaInfo.name);
        buildLegendBar();
    }

    function removeSplit(renderer) {
        /* stop split screen mode */
        if (!renderer)
            return;
        if (!renderer.childPlot && !renderer.parentPlot)
            return;
        if (!renderer.isMain) {
            // make sure the left renderer is the active one
            renderer = renderer.childPlot;
            renderer.activatePlot();
        }
        if (mainRenderer && mainRenderer.sliderDiv)
            mainRenderer.div.appendChild(mainRenderer.sliderDiv);
        renderer.unsplit();
        if (mainRenderer)
            mainRenderer.refreshSliderPos(true); // back to single mode: just above grey bar
        mainRenderer = null;

        // restore single-panel count position
        var mainCount = getById("tpCellCount");
        if (mainCount) mainCount.classList.remove("split");

        $("#tpSplitMenuEntry").text("Split Screen");
        buildWatermark(renderer); // clears the watermark now that isSplit() is false
        renderer.drawDots();
        $("#tpSplitOnGene").text(splitButtonLabel(true));
    }

    function activateSplit() {
        // nothing is split yet -> start the split
        $("#splitJoinDiv").show();
        buildWatermark(renderer, true);
        renderer.onActiveChange = onActRendChange;

        // raise the count above the dataset title in split mode
        var mainCount = getById("tpCellCount");
        if (mainCount) mainCount.classList.add("split");

        var currCoordIdx = $("#tpLayoutCombo").val();
        renderer.legend = gLegend;
        renderer.isMain = true;

        mainRenderer = renderer;
        let rend2 = renderer.split();
        rend2.setShowLabels(renderer.doDrawLabels);
        rend2.onSliderChange = onSliderChange;
        buildWatermark(rend2, true);

        renderer.childPlot.legend = gLegend;

        $("#tpSplitMenuEntry").text("Unsplit Screen");
        $("#mpCloseButton").click( function() { removeSplit(renderer);} );
        $("#tpSplitOnGene").text(splitButtonLabel(false));

    }

    function onSplitClick() {
        /* user clicked on View > Split Screen */
        if (!renderer.childPlot && !renderer.parentPlot) {
            activateSplit();
            changeUrl({"split": "1"});
        } else {
            removeSplit(renderer);
            changeUrl({"split": null});
        }
        renderer.drawDots();
    }

    //function groupAverages(geneArrs, arrGroups, groupCount) {
    //    /* given an array of gene expression vectors (ints), and a 2nd array that assigns these to groups,
    //    return an array of the arrays with the averages for the groups (as integers)
    //    */
    //    let geneAvgs = [];

    //    for (let geneIdx=0; geneIdx < geneArrs.length; geneIdx++) {
    //        let geneArr = geneArrs[geneIdx];

    //        let groupSums = new Uint32Array(groupCount);
    //        let groupCounts = new Uint32Array(groupCount);

    //        for (let i=0; i<geneArr.length; i++) {
    //            let group = arrGroups[i];
    //            groupSums[group] += geneArr[i];
    //            groupCounts[group]++;
    //        }

    //        let groupAvgs = [];
    //        for (var groupIdx=0; groupIdx < groupCount; groupIdx++)
    //        {
    //            var cellCount = groupCounts[groupIdx];
    //            var groupAvg = 0;
    //            if (cellCount!==0)
    //                groupAvg = Math.round(groupSums[groupIdx]/cellCount);
    //            groupAvgs.push(groupAvg);
    //        }
    //        geneAvgs.push(groupAvgs);

    //    }
    //    return geneAvgs;
    //}

    function onHeatCellClick(geneName, clusterName) {
        /* color by gene and select all cells in cluster */
        if (db.heatmap)
            db.heatmap.highlightRow(geneName);
        else
            colorByLocus(geneName);
    }

    function onHeatCellHover(rowIdx, colIdx, rowName, colName, value, cellCount, ev, metaHover) {
        /* user hovers over a cell on the heatmap */
        let htmls = [];
        if (metaHover) {
            if (rowName || colName)
                htmls.push((rowName || colName) + "<br>");
            htmls.push("<b>" + metaHover.fieldName + "</b>: " + metaHover.value);
        } else {
            if (rowName)
                htmls.push(rowName);
            if (colName)
                htmls.push(colName)
            if (value!==null) {
                var valLabel = (cellCount === 1) ? "Value" : "Average";
                htmls.push("<br><b>" + valLabel + "</b>: " + parseFloat(value).toPrecision(3));
            }
            if (cellCount!==null && cellCount!==undefined)
                htmls.push("<br><b>" + capitalize(gSampleDesc) + "s</b>: " + cellCount);
        }
        if (htmls.length === 0)
            hideTooltip();
        else
            showTooltip(ev.clientX+15, ev.clientY, htmls.join(" "));
    }

    function plotHeatmap(divEl, metaName, exprData) {
        /* Create the heatmap from exprData and put it under the DOM Element div.
        */
        let heatmap = db.heatmap;

        var colors = makeColorPalette("blueWhiteRed", exprBinCount);

        let syms = exprData.syms;
        let metaLabels = exprData.metaLabels;

        let cellCounts = exprData.cellCounts;

        let binCount = colors.length;

        let geneVals = convExprDataForHeatmap(exprData,  binCount);

        let conf = { nullColor: cNullColor, doFlip: true, primaryFieldName: metaName };
        heatmap.loadData(metaLabels, syms, colors, geneVals.rowBins, geneVals.rowAvgs, cellCounts, conf, exprData.metaMatrix, exprData.geneAnnotMatrix);
        heatmap.draw();
        heatmap.onCellHover = onHeatCellHover;
        heatmap.onClick = onHeatCellClick;
    }

    function removeHeatmap() {
        /* remove the heatmap */
        db.heatmap.div.remove();
        delete db.heatmap;
        renderer.div.style.display = '';
        $("#tpLegendBar").show();
        renderer.drawDots();
        changeUrl({'heat':null});
    }

    function convExprDataForHeatmap(exprData, binCount) {
        /* given an exprData object, return an array with geneExpr averages and their bins */
        /* rows is an array of [cellCount, zeroPerc, avg] */
        /* Return obj with rowBins and rowAvgs */
        let rows = exprData.rows;
        let avgMin = exprData.allAvgMin;
        let avgMax = exprData.allAvgMax;
        let binSize = (avgMax-avgMin)/binCount;

        let rowBins = [];
        let rowAvgs = [];

        for (let rowI=0; rowI < rows.length; rowI++) {
            let row = rows[rowI];
            let binRow = [];
            let avgRow = [];
            for (let colI=0; colI < row.length; colI++) {
                let colData = row[colI];
                let avgExpr = colData[1];
                // at the edge, floating point problems can make it sometimes 21, so use Math.min
                let colBin = Math.min(binCount-1, Math.round((avgExpr-avgMin) / binSize));
                binRow.push(colBin);
                avgRow.push(avgExpr);
            }
            rowBins.push(binRow);
            rowAvgs.push(avgRow);
        }
       return { rowBins, rowAvgs };
    }

    //function drawHeatmap(div) {
        //changeUrl({"heat":"1"});

        //let resultCount = 0;
        //let metaInfo = null;

        //function partDone() {
            //resultCount++;
            //if (resultCount===2)
                //plotHeatmap(metaInfo, binnedExprVecs, geneSyms, div);
        //}

        //function onClusterMetaDone(metaArr, metaInfo) {
            //metaInfo.arr = metaArr;
            //partDone();
        //}

        //function onGenesDoneHeatMap(geneVecs) {
            ///* */
            //for (var geneInfo of geneVecs) {
                //geneSyms.push(geneInfo[0]); // gene symbol
                //binnedExprVecs.push(geneInfo[1]);
                //rawExprVecs.push(geneInfo[4]);
            //}
            //partDone();
        //}

        ///* user clicked on View > Heatmap */
        //if (db && db.heatmap) {
            //removeHeatmap();
        //}
        //else {
            //if (!db.conf.quickGenes) {
                //alert("No quick genes defined for this dataset. Heatmaps currently only work if "+
                    //"a list of dataset-specific genes is defined. " +
                    //"Add a statement quickGenesFile to cellbrowser.conf and put a few gene symbols "+
                    //"into the file, one per line.");
                //return;
            //}
            //db.loadGeneSetExpr(onGenesDoneHeatMap);
            //metaInfo = getClusterFieldInfo();
            //db.loadMetaVec(metaInfo, onClusterMetaDone, onProgress, {}, db.conf.binStrategy);
        //}
    //}

    function onHeatClick() {
        switchToHeat();
    }

    function onClusterNameClick(clusterName, clusterLabel, event, skipFieldCheck) {
        /* build and open the dialog with the marker genes table for a given cluster */
        if (!skipFieldCheck) {
            var metaInfo = getClusterFieldInfo();
            var isNumber = false;
            var nameIdx = null;
            if (metaInfo.type == "int" || metaInfo.type == "float") {
                isNumber = true;
            } else {
                nameIdx = metaInfo.ui.shortLabels.indexOf(clusterName);
            }
            if (event.altKey || event.shiftKey) {
                db.loadMetaVec(metaInfo, function(values) {
                    var clusterCells = [];
                    for (var i = 0, I = values.length; i < I; i++) {
                        if (isNumber && metaInfo.origVals[i].toFixed(2) == clusterName) {
                            clusterCells.push(i);
                        } else if (!isNumber && values[i] == nameIdx) {
                            clusterCells.push(i);
                        }
                    }
                    if (event.altKey) {
                        renderer.selectSet(clusterCells);
                    } else if (event.shiftKey) {
                        var selection = renderer.getSelection();
                        selection = selection.concat(clusterCells);
                        renderer.selectSet(selection);
                    }
                    renderer.drawDots();
                });
                return;
            }

            // if current label field does not have markers, do nothing else
            if (metaInfo.name != renderer.getLabelField()) {
                alert("There are no markers for this field");
                return;
            }
        }

        var tabInfo = db.conf.markers; // list with (label, subdirectory)

        if(DEBUG) console.log("building marker genes window for "+clusterName);
        var htmls = [];
        htmls.push("<div style='padding: 0 1em'>");
        htmls.push("<div id='tpPaneHeader' style='padding: 0.4em 0'>");

        var buttons = [];
        var tabDownloads = []; // per-tab {url, fileName}, filled in the tab loop below

        if (tabInfo===undefined || tabInfo.length===0) {
            tabInfo = [];
            buttons.push({
                text:"Close",
                click: function() { $( this ).dialog( "close" ) }
            });
            htmls.push("No marker genes are available in this dataset. " +
                "To add marker genes, if this is the cells.ucsc.edu website, contact us (cells@ucsc.edu) and ask us to add cluster markers " +
                "or contact the original authors of the dataset and ask them to send " +
                " us cluster markers.");
        } else {
            htmls.push("Sorted by the column which is highlighted. Click gene symbols below to color plot by gene<br>");
            buttons.push({
                text:"Download as file",
                click: function() {
                    // download the tab the user is looking at, not the last one built
                    var actIdx = 0;
                    if (tabDownloads.length > 1) {
                        var uiIdx = $("#tabs").tabs("option", "active");
                        if (typeof uiIdx === "number" && uiIdx >= 0)
                            actIdx = uiIdx;
                    }
                    var dl = tabDownloads[actIdx];
                    if (dl===undefined)
                        return;
                    downloadMarkerTsv(dl.url, dl.fileName, dl.extraCols);
                }
            });
        }
        htmls.push("</div>");

        var doTabs = (tabInfo.length>1);

        if (doTabs) {
            htmls.push("<div id='tabs'>");
            htmls.push("<ul>");
            for (var tabIdx = 0; tabIdx < tabInfo.length; tabIdx++) {
                var tabLabel = markerSetLabel(tabInfo[tabIdx].shortLabel);
                htmls.push("<li><a href='#tabs-"+tabIdx+"'>"+tabLabel+"</a>");
            }
            htmls.push("</ul>");
        }

        // The MGI ID table is only used by mouse datasets, so only they fetch it, and the
        // fetch starts here rather than inside the row builder: it then runs alongside the
        // marker TSV downloads instead of after them, so the first marker window a person
        // opens waits for the slower of the two rather than for one and then the other.
        // Every window after that finds the table already in memory and waits for nothing.
        var mgiIdsReady = (getDatasetSpecies()==="mouse") ? loadMgiIds() : Promise.resolve(null);

        var allTabLabels = tabInfo.map(function(t) { return markerSetLabel(t.shortLabel); });
        var markerSetsStr = allTabLabels.length > 1
            ? allTabLabels.slice(0, -1).join(", ") + " and " + allTabLabels[allTabLabels.length-1]
            : allTabLabels[0];
        var currentField = (gLegend.metaInfo && gLegend.metaInfo.name) ? gLegend.metaInfo.name : "";

        for (let tabIdx = 0; tabIdx < tabInfo.length; tabIdx++) {
            var divName = "tabs-"+tabIdx;
            var tabDir = tabInfo[tabIdx].name;
            var sanName = sanitizeName(clusterName);
            var markerTsvUrl = cbUtil.joinPaths([db.url, "markers", tabDir, sanName+".tsv.gz"]);
            var dlExtra = markerDownloadExtraCols(clusterName, currentField,
                                                  markerSetLabel(tabInfo[tabIdx].shortLabel));
            tabDownloads[tabIdx] = {
                url : markerTsvUrl,
                fileName : makeMarkerFileName(markerSetLabel(tabInfo[tabIdx].shortLabel), clusterName),
                extraCols : dlExtra
            };
            htmls.push("<div id='"+divName+"'>");
            htmls.push("Loading...");
            htmls.push("</div>");

            // Name the tab that is empty, not every tab. The old wording listed
            // all tab labels, so an empty tab read as if the cluster had no data
            // anywhere -- misleading when the other tabs do have it.
            var thisTabLabel = markerSetLabel(tabInfo[tabIdx].shortLabel);
            var otherTabs = allTabLabels.filter(function(l) { return l !== thisTabLabel; });
            var errorMsg = "No \u201C"+thisTabLabel+"\u201D for \u201C"+clusterName+"\u201D. "+
                "This cell type is not in that analysis.";
            if (otherTabs.length)
                errorMsg += " Try the other tab"+(otherTabs.length>1?"s":"")+": "+
                            otherTabs.join(", ")+".";
            loadClusterTsv(markerTsvUrl, function(results, localFile, divId, cluster) {
                mgiIdsReady.then(function() {
                    loadMarkersFromTsv(results, localFile, divId, cluster);
                });
            }, divName, clusterName, errorMsg);
        }

        htmls.push("</div>"); // tabs
        htmls.push("</div>"); // padding wrapper

        var winWidth = window.innerWidth - 0.10*window.innerWidth;
        var winHeight = window.innerHeight - 0.10*window.innerHeight;
        var title = "Cluster markers for &quot;"+clusterName+"&quot;";

        // Cell count belongs at the top of the dialog, not repeated down an
        // n_cells column -- it is identical for every row of a cluster.
        if (gLegend && gLegend.rows) {
            for (var cc = 0; cc < gLegend.rows.length; cc++)
                if (gLegend.rows[cc].label === clusterName) {
                    title += " - " + prettyNumber(gLegend.rows[cc].count) +
                             " " + gSampleDesc + "s";
                    break;
                }
        }

        var metaInfo = getClusterFieldInfo();
        if (metaInfo && metaInfo.ui && metaInfo.ui.longLabels) {
            var nameIdx = metaInfo.ui.shortLabels.indexOf(clusterName);
            if (nameIdx !== -1) {
                var longLabel = metaInfo.ui.longLabels[nameIdx];
                if (longLabel && clusterName !== longLabel)
                    title += " - " + longLabel;
            }
        }

        //if (acronyms!==undefined && clusterName in acronyms)
            //title += " - "+acronyms[clusterName];
        showDialogBox(htmls, title, {width: winWidth, height:winHeight, "buttons":buttons});
        hideTooltip();
        $(".ui-widget-content").css("padding", "0");
        $("#tabs").tabs();
    }

    function geneListFormat(htmls, s, symbol) {
    /* transform a string in the format dbName|linkId|mouseOver;... to html and push these to the htmls array */
        var dbParts = s.split(";");
        // drop entries for databases that no longer exist, before the separators are worked out,
        // so a retired entry does not leave a stray comma behind
        dbParts = dbParts.filter(function(dbPart) {
            return !deadDbs[dbPart.split("|")[0]];
        });
        for (var i = 0; i < dbParts.length; i++) {
            var dbPart = dbParts[i];
            var idParts = dbPart.split("|");

            var dbName = idParts[0];
            var linkId = null;
            var mouseOver = "";

            // linkId and mouseOver are optional
            if (idParts.length>1) {
                linkId = idParts[1];
            }
            if (idParts.length>2) {
                mouseOver = idParts[2];
            }

            var dbUrl = dbLinks[dbName];
            if (dbUrl===undefined)
                htmls.push(dbName);
            else {
                if (linkId==="" || linkId===null)
                    linkId = symbol;
                htmls.push("<a target=_blank title='"+mouseOver+"' data-placement='auto left' class='link' href='"+dbUrl+linkId+"'>"+dbName+"</a>");
            }

            if (i!==dbParts.length-1)
                htmls.push(", ");
        }
    }

    function loadMarkersFromTsv(papaResults, url, divId, clusterName) {
        /* construct a table from a marker tsv file and write as html to the DIV with divID */
        if(DEBUG) console.log("got coordinate TSV rows, parsing...");
        var rows = papaResults.data;

        var headerRow = rows[0];

        // A _geneCards column only appears in files written by older cbMarkerAnnotate runs.
        // The link is built from the gene symbol below instead, gated on the dataset being
        // human. Drop the column rather than render it: it carries no organism check of its
        // own, so keeping it would put GeneCards on e.g. a macaque dataset, where the gate
        // says it should not appear.
        var geneCardsIdx = -1;
        for (var ci = 0; ci < headerRow.length; ci++) {
            if (headerRow[ci].split("|")[0] === "_geneCards") {
                geneCardsIdx = ci;
                break;
            }
        }
        if (geneCardsIdx !== -1) {
            for (var ri = 0; ri < rows.length; ri++) {
                if (rows[ri].length > geneCardsIdx)
                    rows[ri].splice(geneCardsIdx, 1);
            }
            headerRow = rows[0];
        }

        // The links to outside databases that are keyed on the gene symbol alone are built
        // here rather than read from the file, but they get a column of their own so they line
        // up with the annotation columns cbMarkerAnnotate writes. One column holds all of them,
        // the way _expr holds BrainSpan LMD and MouseDev together.
        // The column is only added when this dataset will actually produce a link, so a dataset
        // that produces none does not get an empty column. That is the rule cbMarkerAnnotate
        // uses on its own columns.
        var dsSpecies = getDatasetSpecies();
        var hubUrl = makeHubUrl();
        var showGeneCards = (dsSpecies==="human");
        var showMgi = (dsSpecies==="mouse");
        var linksInserted = (hubUrl!==null || showGeneCards || showMgi);
        if (linksInserted) {
            for (var li = 0; li < rows.length; li++) {
                if (rows[li].length > 1)   // skip the trailing empty row papaparse leaves
                    rows[li].splice(2, 0, li===0 ? "_links" : "");
            }
            headerRow = rows[0];
        }

        var htmls = [];

        var markerListIdx = parseInt(divId.split("-")[1]);
        var markerInfo = db.conf.markers[markerListIdx];
        var selectOnClick = markerInfo.selectOnClick;
        var sortColumn = markerInfo.sortColumn || 1;
        // sortColumn counts the columns as displayed, which do not include the leading id
        // column, so inserting Links at displayed position 1 moves every column at or after it
        // one to the right. Without this the default sort of 1 lands on Links, where sorting
        // does nothing, instead of on the first real column.
        if (linksInserted && sortColumn >= 1)
            sortColumn += 1;
        var sortOrder = markerInfo.sortOrder || "asc";
        var sortOrderNum = 0;
        if (sortOrder==="desc")
            sortOrderNum = 1;

        var tableId = "tpMarkerTable-"+markerListIdx;

        // Optional column reordering: build permutation from markerInfo.columnOrder
        var symColIdx = 1; // default: symbol is at col 1
        var reorderRow = null;
        if (markerInfo.columnOrder) {
            var nameToIdx = {};
            for (var ci = 0; ci < headerRow.length; ci++)
                nameToIdx[headerRow[ci].split("|")[0]] = ci;
            var perm = [0]; // col 0 (id/geneId) always first
            markerInfo.columnOrder.forEach(function(name) {
                var idx = nameToIdx[name];
                if (idx !== undefined && idx !== 0) perm.push(idx);
            });
            for (var ci = 1; ci < headerRow.length; ci++)
                if (perm.indexOf(ci) === -1) perm.push(ci);
            symColIdx = perm.indexOf(1);
            reorderRow = function(row) {
                return perm.map(function(pi) { return row[pi] !== undefined ? row[pi] : ""; });
            };
            headerRow = reorderRow(headerRow);
        }

        //htmls.push("<table class='table' data-sortlist='[[1,1],[4,0]]' id='tpMarkerTable'>");
        // tablesorter wants 0/1 here, not the "asc"/"desc" string, otherwise the
        // sortlist is invalid and the configured sortOrder is silently ignored
        htmls.push("<table class='table' data-sortlist='[["+sortColumn+","+sortOrderNum+"]]' id='"+tableId+"'>");
        htmls.push("<thead>");
        var hprdCol = null;
        var linksCol = null;
        var geneListCol = null;
        var exprCol = null;
        var pValCol = null;
        var logFcCol = null;
        var doDescSort = false;
        for (var i = 1; i < headerRow.length; i++) {
            var colLabel = headerRow[i];
            var isNumber = false;

            if (colLabel.indexOf('|') > -1) {
                var parts = colLabel.split("|");
                colLabel = parts[0];
                var colType = parts[1];
                if (colType==="int" || colType==="float")
                    isNumber = true;
            }

            var width = null;
            if (colLabel==="_geneLists") {
                colLabel = "Phenotype and Disease";
                geneListCol = i;
            }
            else if (colLabel==="pVal" || /[pP].[Vv]al.*/.test(colLabel)) {
                if (colLabel==="pVal" || colLabel==="p_val" || colLabel==="p-value")
                    colLabel = "P-value";
                pValCol = i-1; // the table displayed does not have the "id" column
                isNumber = true;
                if (i===2)
                    doDescSort = true;
            }
            else if (colLabel==="_expr") {
                colLabel = "Expression";
                exprCol = i-1; // table displayed does not have the "id" column
            }
            else if (colLabel==="_hprdClass") {
                hprdCol = i;
                colLabel = "Protein Class (HPRD)";
                width = "200px";
            }
            else if (colLabel==="_zfin") {
                colLabel = "ZFIN";
            }
            else if (colLabel==="_links") {
                colLabel = "Links";
                linksCol = i;
            }

            if (logFcCol === null && /log.*fc/i.test(colLabel)) {
                logFcCol = i;
            }

            var addStr = "";
            if (isNumber)
                //addStr = " data-sort-method='number'";
                addStr = " sorter='number'";
                //addStr = ' class="{sorter: \'number\'}"';

            if (width===null)
                htmls.push("<th"+addStr+">");
            else
                htmls.push("<th style='width:"+width+"'"+addStr+">");
            if (markerInfo.columnLabels && markerInfo.columnLabels[colLabel])
                colLabel = markerInfo.columnLabels[colLabel];
            else
                colLabel = colLabel.replace(/_/g, " ");
            htmls.push(colLabel);
            htmls.push("</th>");
        }
        htmls.push("</thead>");

        var MAX_UNFILTERED_ROWS = 200;
        var enrichedCount = 0;
        var depletedCount = 0;

        // collect all non-empty data rows for full-dataset filtering
        var allDataRows = [];
        for (let i = 1; i < rows.length; i++) {
            var row = rows[i];
            if ((row.length===1) && row[0]==="") continue;
            allDataRows.push(row);
            if (logFcCol !== null && logFcCol < row.length) {
                var logFcVal = parseFloat(row[logFcCol]);
                if (!isNaN(logFcVal)) {
                    if (logFcVal > 0) enrichedCount++;
                    else depletedCount++;
                }
            }
        }

        if (reorderRow)
            allDataRows = allDataRows.map(reorderRow);

        function buildRowsHtml(subset) {
            var h = [];
            for (var i = 0; i < subset.length; i++) {
                var row = subset[i];
                var enrichAttr = "";
                if (logFcCol !== null && logFcCol < row.length) {
                    var logFcVal = parseFloat(row[logFcCol]);
                    if (!isNaN(logFcVal))
                        enrichAttr = " data-enrich='" + (logFcVal > 0 ? "enriched" : "depleted") + "'";
                }
                h.push("<tr" + enrichAttr + ">");
                var geneId = row[0];
                if (geneId.indexOf("|") > -1)
                    geneId = geneId.split("|")[0];
                var geneSym = row[symColIdx];
                for (var j = 1; j < row.length; j++) {
                    var val = row[j];
                    h.push("<td>");
                    if (j === symColIdx) {
                        h.push("<a data-gene='"+geneId+"' class='link tpLoadGeneLink'>"+geneSym+"</a>");
                    } else if (j === linksCol) {
                        var extLinks = [];
                        if (hubUrl!==null) {
                            var fullHubUrl = hubUrl+"&position="+geneSym+"&singleSearch=knownCanonical";
                            extLinks.push(extLink(fullHubUrl, "Genome", "link to UCSC Genome Browser"));
                        }
                        if (showGeneCards)
                            extLinks.push(extLink(dbLinks.GeneCards+encodeURIComponent(geneSym), "GeneCards", "link to GeneCards"));
                        if (showMgi) {
                            var mouseUrls = mgiLinkUrls(geneSym);
                            extLinks.push(extLink(mouseUrls.mgi, "MGI", "link to Mouse Genome Informatics"));
                            extLinks.push(extLink(dbLinks.AllenMouseISH+encodeURIComponent(geneSym), "Allen ISH",
                                "in-situ hybridization images in the Allen Mouse Brain Atlas"));
                            extLinks.push(extLink(mouseUrls.impc, "IMPC",
                                "knockout phenotypes at the International Mouse Phenotyping Consortium"));
                        }
                        h.push(extLinks.join(", "));
                    } else {
                        if (val.startsWith("./")) {
                            var imgUrl = val.replace("./", db.url+"/");
                            var imgHtml = '<img width="100px" src="'+imgUrl+'">';
                            val = "<a data-toggle='tooltip' data-placement='auto' class='tpPlots link' target=_blank title='"+imgHtml+"' href='"+ imgUrl + "'>plot</a>";
                        }
                        if (j===geneListCol || j===exprCol)
                            geneListFormat(h, val, geneSym);
                        else if (j===pValCol)
                            h.push(parseFloat(val).toPrecision(5));
                        else
                            geneListFormat(h, val, geneSym);
                    }
                    h.push("</td>");
                }
                h.push("</tr>");
            }
            return h.join("");
        }

        htmls.push("<tbody>");
        htmls.push(buildRowsHtml(allDataRows.slice(0, MAX_UNFILTERED_ROWS)));
        htmls.push("</tbody>");
        htmls.push("</table>");

        var totalRows = allDataRows.length;
        if (totalRows > MAX_UNFILTERED_ROWS)
            htmls.push("<p id='tpMarkerRowNote-"+markerListIdx+"' style='color:#888; font-size:85%; margin-top:4px'>Showing top "+MAX_UNFILTERED_ROWS+" of "+totalRows+" rows. Use the filter above to search all rows.</p>");

        // sub function ----
        function onMarkerGeneClick(ev) {
            /* user clicks onto a gene in the table of the marker gene dialog window */
            var geneIdOrSym = ev.target.getAttribute("data-gene");

            // old marker tables do not contain the geneIds. For these we need to resolve the symbol to an ID
            if (!db.isAtacMode() && db.geneOffsets[geneIdOrSym]===undefined) {
                var geneIds = db.findGenesExact(geneIdOrSym);
                if (geneIds.length===0)
                    alert("Symbol "+geneIdOrSym+" is not in the expression matrix. This can happen when markers were calculated before the matrix was filtered or if the authors added invalid markers. Internal error. Please contact us at cells@ucsc.edu");
                if (geneIds.length!==1)
                    alert("Symbol "+geneIdOrSym+" resolves to more than one geneId. Internal error? Please contact us at cells@ucsc.edu");
                geneIdOrSym = geneIds[0];
            }

            $(".ui-dialog").remove(); // close marker dialog box
            if (selectOnClick) {
                clusterField = db.conf.labelField;
                var queryList = [{'m':clusterField, 'eq':clusterName}];
                findCellsMatchingQueryList(queryList, function(cellIds) {
                        renderer.selectSet(cellIds);
                        //changeUrl({'select':JSON.stringify(queryList)});
                });
            }

            // the marker table historically only contains symbols (this was a mistake)
            // colorByLocus will automatically resolve them to IDs.
            colorByLocus(geneIdOrSym);
        }
        // ----

        var btnGroupId = "tpEnrichBtns-"+markerListIdx;
        if (logFcCol !== null && enrichedCount > 0 && depletedCount > 0) {
            var btnHtml = "<div style='margin-bottom:6px'>" +
                "<div id='"+btnGroupId+"' class='btn-group btn-group-xs' role='group'>" +
                "<button type='button' class='btn btn-default active' data-val='all'>All</button>" +
                "<button type='button' class='btn btn-default' data-val='enriched'>Enriched (logFC &gt; 0)</button>" +
                "<button type='button' class='btn btn-default' data-val='depleted'>Depleted (logFC &lt; 0)</button>" +
                "</div></div>";
            htmls.unshift(btnHtml);
        }

        $("#"+divId).html(htmls.join(""));

        if (logFcCol !== null && enrichedCount > 0 && depletedCount > 0) {
            $("#"+btnGroupId+" button").on("click", function() {
                $("#"+btnGroupId+" button").removeClass("active");
                $(this).addClass("active");
                var val = $(this).data("val");
                var $rows = $("#"+tableId+" tbody tr");
                if (val === "all") {
                    $rows.show();
                } else {
                    $rows.each(function() {
                        $(this).toggle($(this).data("enrich") === val);
                    });
                }
            });
        }

        var sortOpt = {};
        var tableOpt = { sortList: [[pValCol,0]], theme: "bootstrap", widgets : [ "uitheme", "filter", "columns", "zebra" ],
        };
        if (doDescSort)
            tableOpt.sortList[0][1] = 1; // = sort first column descending
        var $table = $("#"+tableId);
        //new Tablesort(document.getElementById('tpMarkerTable'), tableOpt);
        $table.tablesorter(tableOpt);
        //$('#tpMarkerTable').trigger('sorton', tableOpt.sortList); // does not work, though documented
        // this is a pretty bad hack, but I have no idea why the sortList option doesn't work above...
        // It used to sort displayed column 1 no matter what. That was the first real column
        // until the Links column was inserted in front of it, and sorting Links does nothing
        // because every row of it is the same. sortColumn is that index, already shifted past
        // Links where one was added, and it defaults to 1, so this is unchanged for a table
        // without a Links column.
        $("[data-column='"+sortColumn+"']").trigger("sort"); // this seems to work!
        if (doDescSort)
            $("[data-column='"+sortColumn+"']").trigger("sort"); // second click...

        // When there are more rows than MAX_UNFILTERED_ROWS, re-render from the full
        // dataset on filter changes so all rows are searchable, not just the first 200.
        if (totalRows > MAX_UNFILTERED_ROWS) {
            // Unbind tablesorter's own filter listeners so they don't conflict with ours
            $table.find(".tablesorter-filter").off("keyup.tsfilter search.tsfilter input.tsfilter change.tsfilter keyup.tablesorter search.tablesorter input.tablesorter change.tablesorter");
            var filterTimer = null;
            $table.find(".tablesorter-filter").on("keyup search", function() {
                clearTimeout(filterTimer);
                filterTimer = setTimeout(function() {
                    // collect per-column queries; table col 0 maps to data cols 0+1, col N maps to data col N+1
                    var colQueries = [];
                    $table.find(".tablesorter-filter").each(function() {
                        colQueries.push($(this).val().trim().toLowerCase());
                    });
                    var hasFilter = colQueries.some(function(q) { return q !== ""; });
                    var subset;
                    if (!hasFilter) {
                        subset = allDataRows.slice(0, MAX_UNFILTERED_ROWS);
                        $("#tpMarkerRowNote-"+markerListIdx).show();
                    } else {
                        subset = allDataRows.filter(function(r) {
                            return colQueries.every(function(q, c) {
                                if (q === "") return true;
                                // table col 0 = data cols 0 (geneId) and 1 (symbol); col N = data col N+1
                                if (c === 0) return String(r[0]).toLowerCase().indexOf(q) !== -1 || String(r[1]).toLowerCase().indexOf(q) !== -1;
                                return r[c + 1] !== undefined && String(r[c + 1]).toLowerCase().indexOf(q) !== -1;
                            });
                        });
                        $("#tpMarkerRowNote-"+markerListIdx).hide();
                    }
                    $table.find("tbody").html(buildRowsHtml(subset));
                    $(".tpLoadGeneLink").off("click").on("click", onMarkerGeneClick);
                }, 300);
            });
        }

        $(".tpLoadGeneLink").on("click", onMarkerGeneClick);
        activateTooltip(".link");

        var ttOpt = {"html": true, "animation": false, "delay":{"show":100, "hide":100} };
        $(".tpPlots").bsTooltip(ttOpt);
    }

    var digitTest = /^\d+$/,
        keyBreaker = /([^\[\]]+)|(\[\])/g,
        plus = /\+/g,
        paramTest = /([^?#]*)(#.*)?$/;

    function deparam(params){
    /* https://github.com/jupiterjs/jquerymx/blob/master/lang/string/deparam/deparam.js */
        if(! params || ! paramTest.test(params) ) {
            return {};
        }

        var data = {},
            pairs = params.split('&'),
            current;

        for(var i=0; i < pairs.length; i++){
            current = data;
            var pair = pairs[i].split('=');

            // if we find foo=1+1=2
            if(pair.length !== 2) {
                pair = [pair[0], pair.slice(1).join("=")];
            }

            var key = decodeURIComponent(pair[0].replace(plus, " ")),
                value = decodeURIComponent(pair[1].replace(plus, " ")),
                parts = key.match(keyBreaker);

            for ( var j = 0; j < parts.length - 1; j++ ) {
                var part = parts[j];
                if (!current[part] ) {
                    // if what we are pointing to looks like an array
                    current[part] = digitTest.test(parts[j+1]) || parts[j+1] === "[]" ? [] : {};
                }
                current = current[part];

            }
            var lastPart = parts[parts.length - 1];
            if(lastPart === "[]"){
                current.push(value);
            }else{
                current[lastPart] = value;
            }
        }
        return data;
    }

    function changeUrl(vars, doReset) {
    /* push the variables (object) into the history as the current URL. key=null deletes a variable. 
     * To remove all current URL vars, call with doReset = True
     * */

       // first get the current variables from the URL of the window
       var myUrl = window.location.href;
       myUrl = myUrl.replace("#", "");
       var urlParts = myUrl.split("?");
       var baseUrl = urlParts[0];

       let urlVars;
       if (doReset===undefined || doReset===false) {
           var queryStr = urlParts[1];
           urlVars = deparam(queryStr); // parse key=val&... string to object
       } else {
           urlVars = {}; // ignore all current vars
       }

       // overwrite everthing that we got
       for (var key in vars) {
           var val = vars[key];
           if (val===null || val==="") {
               if (key in urlVars)
                   delete urlVars[key];
            } else
               urlVars[key] = val;
       }

       var argStr = jQuery.param(urlVars); // convert to query-like string
       argStr = argStr.replace(/%20/g, "+");

       var dsName = "noname";
       if (db!==null)
            dsName = db.getName();

       if (argStr.length > 1000)
           warn("Cannot save current changes to the URL, the URL would be too long. "+
               "You can try to shorten some cluster labels to work around the problem temporarily. "+
               "But please contact us at cells@ucsc.edu and tell us about the error. Thanks!");
        else {
           var newUrl = baseUrl+"?"+argStr;
           if (newUrl===window.location.href)
               return; // an identical history entry would need two clicks on the back button
           if (gHistoryReplace)
               history.replaceState({}, dsName, newUrl);
           else
               history.pushState({}, dsName, newUrl);
        }
    }

    function shownDatasetName() {
        /* return the name of the collection shown in the open dataset dialog, or the loaded dataset,
         * or null if neither */
        var dlg = $("#tpDialog");
        if (dlg.length!==0 && dlg.attr("data-coll")!==undefined && dlg.is(":visible"))
            return dlg.attr("data-coll");
        if (db!==null && db.conf && db.conf.metaFields)
            return db.name;
        return null;
    }

    function onPopState(ev) {
        /* the user pressed the browser's back or forward button: show the collection or the
         * dataset in the URL, if it is not the one already shown. Other URL changes, e.g. the gene,
         * are not undone. */
        var newName = getDatasetNameFromUrl();
        var oldName = shownDatasetName();
        if (newName===oldName)
            return;

        // dataset already loaded, the dialog on top of it shows a collection: close the dialog
        if (db!==null && db.conf && db.conf.metaFields && db.name===newName) {
            $(".ui-dialog-content").dialog("close");
            return;
        }

        // when going back up, select the dataset or collection we came from
        var selName;
        if (oldName!==null) {
            var depth = (newName==="") ? 0 : newName.split("/").length;
            selName = oldName.split("/").slice(0, depth+1).join("/");
        }

        loadCollectionInfo(newName, function(dsInfo) {
            // the URL may have changed again while the file was loading
            if (getDatasetNameFromUrl()!==newName)
                return;
            gHistoryReplace = true;
            try {
                if (dsInfo.metaFields)
                    loadDataset(newName, false);
                else
                    openDatasetDialog(dsInfo, selName);
            } finally {
                gHistoryReplace = false;
            }
        });
    }

    function delVars(varNames) {
        /* remove a CGI variable from the URL */
        var o = {};
        for (var varName of varNames)
            o[varName] = null;
        changeUrl(o);
    }

    function delState(varName) {
        /* remove a CGI variable from the URL */
        var o = {};
        o[varName] = null;
        changeUrl(o);
    }

    function addStateVar(varName, varVal) {
        /* add a CGI variable to the URL */
        var o = {};
        o[varName] = varVal;
        changeUrl(o);
    }

    function getVar(name, defVal) {
        /* get query variable from current URL or default value if undefined */
       var myUrl = window.location.href;
       myUrl = myUrl.split("#")[0]; // remove anchor from URL
       var urlParts = myUrl.split("?");
       var queryStr = urlParts[1];
       var varDict = deparam(queryStr); // parse key=val&... string to object
       if (varDict[name]===undefined)
           return defVal;
       else
           return varDict[name];
    }

    function getVarSafe(name, defVal) {
        let val = getVar(name, defVal);
        if (val)
            val = val.replace(/\W/g, '');
        return val;
    }

    function pushZoomState(zoomRange) {
        /* write the current zoom range to the URL. Null to remove it from the URL. */
       if (zoomRange===null)
            changeUrl({zoom:null});
       else
           changeUrl({zoom:zoomRange.minX.toFixed(5)+"_"+zoomRange.maxX.toFixed(5)+"_"+zoomRange.minY.toFixed(5)+"_"+zoomRange.maxY.toFixed(5)});
    }

    function getZoomRangeFromUrl() {
        /* return a zoomRange object based on current URL */
        var zoomStr = getVar("zoom", null);
        if (zoomStr===null)
            return null;
        var zs = zoomStr.split("_");
        if (zs.length!==4)
            return null;
        var zoomRange = {};
        zoomRange.minX = parseFloat(zs[0]);
        zoomRange.maxX = parseFloat(zs[1]);
        zoomRange.minY = parseFloat(zs[2]);
        zoomRange.maxY = parseFloat(zs[3]);
        return zoomRange;
    }

    // subdomains that map to a "projects" facet filter on the homepage
    // dataset-picker dialog, instead of a single dataset/collection name.
    // e.g. sfari.cells.ucsc.edu -> cells.ucsc.edu?proj=SFARI, showing a
    // live, auto-updating list of every dataset tagged projects=["SFARI"].
    // One subdomain per project: adding a second key for the same project
    // just gives readers two URLs to remember for the same page. Additional
    // subdomains, including ones added after this code ships, belong in
    // projects.tsv (see loadProjectSubdomains below), not here.
    var PROJECT_SUBDOMAINS = {
        "sfari": "SFARI",
        "hbca": "Human Breast Cell Atlas",
    };

    function loadProjectSubdomains(onDone) {
        /* Read "projects.tsv" from the web root, if present, and add its
         * subdomain -> project pairs to PROJECT_SUBDOMAINS (entries in the file
         * win over the built-in ones above). Two tab-separated columns, lines
         * starting with # are ignored. Like cb.conf, a missing file is normal and
         * the built-in list is used. It always calls back, so startup is never
         * blocked. */
        $.ajax({ url: "projects.tsv", dataType: "text", cache: false })
            .done(function(text) {
                var lines = text.split("\n");
                for (var i = 0; i < lines.length; i++) {
                    var line = lines[i].replace(/\r$/, "");
                    if (line.trim()==="" || line.charAt(0)==="#")
                        continue;
                    var parts = line.split("\t");
                    if (parts.length < 2 || parts[0].trim()==="" || parts[1].trim()==="")
                        continue;
                    PROJECT_SUBDOMAINS[parts[0].trim().toLowerCase()] = parts[1].trim();
                }
            })
            .always(function() {
                onDone();
            });
    }

    function redirectIfSubdomain() {
        /* rewrite the URL if at ucsc and subdomain is specified
         * e.g. autism.cells.ucsc.edu -> cells.ucsc.edu?ds=autism
         * or, for a known project subdomain, e.g.
         * sfari.cells.ucsc.edu -> cells.ucsc.edu?proj=SFARI */
        /* we cannot run in the subdomain, as otherwise localStorage and
         * cookies are not shared */

        // at UCSC, the dataset can be part of the hostname
        // we got a "* CNAME" in the campus DNS server for this.
        // it's easier to type, and pretty in manuscripts e.g.
        // autism.cells.ucsc.edu instead of cells.ucsc.edu?ds=autism
        var myUrl = new URL(window.location.href);
        var hostName = myUrl.hostname;
        if (hostName.endsWith("cells.ucsc.edu")) {
            var hostParts = hostName.split(".");
            if (hostParts.length===4) {
                var datasetName = hostParts[0];
                hostParts.shift();
                myUrl.hostname = hostParts.join(".");
                // hostnames are case-insensitive, so HBCA and hbca must agree
                var subKey = datasetName.toLowerCase();
                if (PROJECT_SUBDOMAINS.hasOwnProperty(subKey)) {
                    myUrl.search = "proj="+slugify(PROJECT_SUBDOMAINS[subKey]);
                } else {
                    myUrl.search = "ds="+datasetName;
                }
                window.location.replace(myUrl.href);
                return true;
            }
        return false;
        }
    }

    function getDatasetNameFromUrl() {
        /* search for the "ds" parameter or a DNS hostname that indicates the dataset */
        // if ds=xxx was found in the URL, load the respective dataset
        var datasetName = getVar("ds");
        if (datasetName)
            datasetName = datasetName.replace(/ /g, "/"); // + is easier to type than %23

        if (datasetName===undefined)
            datasetName = "";
        // hacks for July 2018 and for backwards compatibility with previous version
        else if (datasetName==="autism10X" || datasetName==="autism10x")
            datasetName = "autism";
        else if (datasetName==="aparna")
            datasetName = "cortex-dev";
        else if (datasetName && datasetName.toLowerCase()==="adultpancreas")
            datasetName = "adultPancreas"
        else
        // adult pancreas is the only dataset with an uppercase letter
        // make sure that at least at UCSC, dataset names are always lowercased.
        // The reason is that at UCSC, the datasetname can be part of the URL as a hostname,
        // e.g. cortex-dev.cells.ucsc.edu, which the user could enter as CoRTex-dev.cells.ucsc.edu
        // On all other servers, this is not an issue
        // (But never do this for subdatasets, because they often include uppercase letters and are not
        // in the URL hostname part)
            if (datasetName && pageAtUcsc() && datasetName.indexOf("/")===-1 )
                datasetName = datasetName.toLowerCase();
        return datasetName;
    }

    /* ==== MAIN ==== ENTRY FUNCTION */
    function main(rootMd5, markerMd5) {
        /* Load the site config first (it may set the login API endpoint), then
         * start the app. loadClientConf always calls back, even if cb.conf is
         * absent, so startup is never blocked by a missing config file. */
        initDebugMode();
        loadClientConf(function() {
            // rootMd5 is baked into index.html from the dataset.json sitting next
            // to the code. With dataRoot set we read a different dataset.json, so
            // that md5 describes the wrong file: it would pin the cache-buster to
            // a value that never changes when the real one does, hiding new
            // datasets. Drop it and let loadConfig() fall back to a random buster.
            // the same for the md5 of the marker database index
            gMarkerMd5 = markerMd5 || null;
            if (cbUtil.dataRoot !== "") {
                rootMd5 = null;
                gMarkerMd5 = null;
            }
            loadProjectSubdomains(function() {
                mainInit(rootMd5);
            });
        });
    }

    function mainInit(rootMd5) {
        /* start the data loaders, show first dataset. If in  */
        changeUrl({"nc":null});
        if (redirectIfSubdomain()) {
            return;
        }

        changeUrl({"nc":null});
        window.addEventListener("popstate", onPopState);
        setupKeyboard();
        // 'Open in IGV' links in the dataset info pane and the IGV toolbar button
        $(document).on("click", ".tpIgvLink", onIgvLinkClick);
        buildMenuBar();
        checkLoginState();  // updates the account menu once /api/auth/me responds
        // Report and clear the ?cbAuth=... an OAuth callback redirected us back
        // with. Runs after buildMenuBar() so the account menu is already in place.
        if (cbLoginEnabled())
            handleOAuthReturn();

        var datasetName = getDatasetNameFromUrl()
        // pre-load dataset.json here?
        menuBarHeight = $('#tpMenuBar').outerHeight(true);

        // Load data; renderer is created in onConfigLoaded once sampleCount is known
        loadDataset(datasetName, false, rootMd5);
    }

    // ============================================================
    // Differential Expression (Redmine #24912)
    // Additive feature. A Tools-menu / Tools-tab launcher opens a builder
    // that takes over the sidebar; A/B cell-type groups are assigned from
    // the legend; the plot recolors by group; a run opens a results pop-up
    // (sortable gene table + volcano); clicking a gene recolors the scatter
    // by expression (reusing the existing gene-search path). New surfaces
    // only — no existing surface is restyled. See the design handoff and
    // plans/differential-expression.md.
    // ============================================================

    var DE_A_COL = "c2603a", DE_B_COL = "42559f", DE_NEUTRAL = "dedcd6";
    // stop polling a job after this long (queue wait plus the worker's own limit)
    var DE_POLL_MAX_MS = 60*60*1000;

    var gDe = {
        active: false,
        field: null,            // metaInfo.name of the cell-type field driving groups
        metaInfo: null,
        a: [], b: [],           // arrays of value-indices (intKeys) per group
        valFilter: '',          // text filter for the in-builder value list
        target: 'A',            // which group a value click assigns to ('A'|'B')
        bMode: 'rest',          // 'rest' | 'pick'; default one-vs-rest
        aField: '', aValues: [], bField: '', bValues: [],   // per-group cross-field filter (multi-value)
        test: 'auto', lfcCut: 1, padjCut: 0.05, minPct: 0.1, subsample: 5000,
        paramsOpen: false,
        running: false, canceled: false, jobId: null,
        runGen: 0,              // bumped per submit and on dataset change; a poll from an older run stops
        results: null,          // snapshot: { genes, nA, nB, aLabel, bLabel, lfcCut, padjCut, minPct, test }
        selectedGene: null,
        sortKey: 'auc', sortDir: -1,
        plotType: 'volcano',    // 'volcano' | 'ma'
        geneFilter: '', side: 'all',
        history: [],            // in-memory recents (this session)
        saved: [],              // this user's saved comparisons (logged in), from the server
        savedOpen: true, recentOpen: false   // collapsible comparison-list sections
    };

    // ---- small helpers -------------------------------------------------

    function deCellTypeField() {
        /* the cell-type / cluster field that group A/B are defined over */
        return db.conf.labelField || (db.getDefaultColorField && db.getDefaultColorField());
    }
    function deFmt(n) {
        /* a count for display. Anything that isn't a finite number shows as "",
         * so a value from a shared annotation or saved comparison can't put
         * markup in the page. */
        if (n===undefined||n===null||n==="") return "";
        n = Number(n);
        return isFinite(n) ? n.toLocaleString() : "";
    }
    function deTypeLabel(intKey) {
        var mi = gDe.metaInfo;
        if (mi.ui && mi.ui.shortLabels && mi.ui.shortLabels[intKey]!==undefined)
            return (mi.ui.shortLabels[intKey]+"").replace(/_/g, " ");
        if (mi.valCounts && mi.valCounts[intKey]) return (mi.valCounts[intKey][0]+"").replace(/_/g, " ");
        return ""+intKey;
    }
    function deTypeCount(intKey) {
        var mi = gDe.metaInfo;
        return (mi.valCounts && mi.valCounts[intKey]) ? (Number(mi.valCounts[intKey][1]) || 0) : 0;
    }
    function deTypeColor(intKey) {
        /* a 6-digit hex color, without the "#". Legend colors can come from a
         * shared annotation, so anything else falls back to grey. */
        if (gLegend && gLegend.rows)
            for (var i=0;i<gLegend.rows.length;i++)
                if (gLegend.rows[i].intKey===intKey) {
                    var c = gLegend.rows[i].color || gLegend.rows[i].defColor;
                    return /^[0-9a-fA-F]{6}$/.test(c) ? c : "888888";
                }
        return "888888";
    }
    function deGroupCount(list) {
        var s=0; for (var i=0;i<list.length;i++) s += deTypeCount(list[i]); return s;
    }
    function deCanvasRect() {
        var c = renderer && renderer.canvas;
        if (!c) return {left:0, top:0, width:600, height:400};
        var r = c.getBoundingClientRect();
        return {left:r.left+window.scrollX, top:r.top+window.scrollY, width:r.width, height:r.height};
    }
    function deMetaEnumFields() {
        var out=[]; var fields = db.getMetaFields ? db.getMetaFields() : (db.conf.metaFields||[]);
        for (var i=0;i<fields.length;i++){
            var f=fields[i];
            if (f.type==="enum" && f.valCounts && f.valCounts.length>1 && f.valCounts.length<200)
                out.push(f);
        }
        return out;
    }

    function deSetField(field){
        // switch the field DE compares on: clear the (field-specific) groups and
        // filters, recolor the map by the new field so its legend drives A/B
        if (!field || field===gDe.field) return;
        gDe.field = field;
        gDe.metaInfo = db.findMetaInfo(field);
        gDe.a=[]; gDe.b=[]; gDe.target='A'; gDe.bMode='rest'; gDe.valFilter='';
        gDe.aField=''; gDe.aValues=[]; gDe.bField=''; gDe.bValues=[];
        colorByMetaField(field, function(){ renderer.drawDots(); deRenderBody(); deRecolorPlot(); });
    }

    // ---- open / close --------------------------------------------------

    function deOpen() {
        if (!db || !db.conf || !deAvailable()) return;
        // Group by whatever categorical field the legend is currently showing, so
        // assignment always matches what the user sees (datasets often color by a
        // clustering field that isn't conf.labelField, e.g. "leiden_1.5 names").
        // Fall back to the configured cell-type field when the current coloring is
        // expression or a non-categorical field.
        var field = null;
        if (gLegend && gLegend.type==="meta" && gLegend.metaInfo && gLegend.metaInfo.type==="enum")
            field = gLegend.metaInfo.name;
        if (!field) field = deCellTypeField();
        if (!field) { alert("This dataset has no cell-type annotation to compare."); return; }
        gDe.field = field;
        gDe.metaInfo = db.findMetaInfo(field);
        gDe.active = true;
        deLoadSavedList();   // async; re-renders the builder when the list arrives

        // Host the builder inside the sidebar Tools tab so the tab bar
        // (Annotation / Genes / Layout / Tools) stays visible and usable.
        // Switch to the Tools tab and swap its content for the builder.
        var toolsIdx = $('#tpLeftTabs a[href="#tpToolsTab"]').parent().index();
        if (toolsIdx >= 0) $("#tpLeftTabs").tabs("option", "active", toolsIdx);

        // While the builder is open, keep it on the Tools tab: block the app's
        // *programmatic* tab switches (e.g. activateTab("meta") fired when a
        // selection or coloring changes), but still let the user click any tab
        // header. jQuery UI marks user clicks with event.originalEvent;
        // programmatic .tabs("option","active") calls have none.
        $("#tpLeftTabs").off("tabsbeforeactivate.de").on("tabsbeforeactivate.de", function(event, ui){
            if (gDe.active && !event.originalEvent &&
                ui.newPanel && ui.newPanel.attr("id") !== "tpToolsTab")
                event.preventDefault();
        });
        deBuildPanel();

        // make sure the legend shows the cell-type field so A/B assignment works
        var needSwitch = (!gLegend || gLegend.type!=="meta" || !gLegend.metaInfo || gLegend.metaInfo.name!==field);
        if (needSwitch) {
            colorByMetaField(field, function(){ renderer.drawDots(); deRenderBody(); deRecolorPlot(); });
        } else {
            buildLegendBar(); // re-render to add the A/B augmentation
            deRenderBody(); deRecolorPlot();
        }
    }

    function deClose() {
        gDe.active = false;
        deHideRunning();
        deCloseResults();
        deClearGene(true);
        $("#tpDeBuilder").remove();
        $("#tpToolsTabMain").show();   // restore the normal Tools-tab content
        $("#tpLeftTabs").off("tabsbeforeactivate.de");
        $("#tpDeLegHint").remove();
        // restore normal cell-type coloring (drops the A/B override and the augmentation)
        if (gDe.field)
            colorByMetaField(gDe.field, function(){ renderer.drawDots(); });
        // gDe.a / gDe.b are kept so re-opening resumes where the user left off
    }

    function deOnDatasetChange() {
        /* A new dataset is loading. Remove every DE overlay (builder, results
         * pop-up, running scrim, legend hint) and reset the builder state to
         * empty, so nothing carries over from the previous dataset: group chips
         * reference the old field's value-indices (which map to nothing here) and
         * the gene coloring is for a gene that may not exist. Unlike deClose() we
         * do NOT re-color — the old renderer/legend is about to be rebuilt for
         * the new dataset. */
        gDe.active = false;
        // stop watching a job for the old dataset, and tell the backend to drop it
        gDe.runGen++;
        gDe.running = false;
        var url = deUrl();
        if (url && gDe.jobId)
            fetch(url+"?jobId="+encodeURIComponent(gDe.jobId), {method:"DELETE"}).catch(function(){});
        deForgetJob(gDe.jobId);
        gDe.jobId=null;
        $("#tpDeBuilder").remove();
        $("#tpToolsTabMain").show();
        $("#tpLeftTabs").off("tabsbeforeactivate.de");
        $("#tpDeLegHint").remove();
        deCloseResults();
        deHideRunning();
        gDe.field=null; gDe.metaInfo=null;
        gDe.a=[]; gDe.b=[]; gDe.target='A'; gDe.bMode='rest';
        gDe.aField=''; gDe.aValues=[]; gDe.bField=''; gDe.bValues=[];
        gDe.results=null; gDe.selectedGene=null; gDe.history=[];
        gDe.sortKey='auc'; gDe.sortDir=-1; gDe.geneFilter=''; gDe.side='all';
        gDe.running=false; gDe.canceled=false; gDe.paramsOpen=false;
    }

    // ---- builder panel (§1) --------------------------------------------

    function deBuildPanel() {
        $("#tpDeBuilder").remove();
        var h = [];
        h.push("<div id='tpDeBuilder'>");
        h.push("<div class='tpDeHead'>");
        h.push("<div class='tpDeTitle'>Differential expression</div>");
        h.push("<div class='tpDeSub'>Build two populations, then compare.</div>");
        h.push("<div class='tpDeClose' id='tpDeCloseBtn' title='Close'>&times;</div>");
        h.push("</div>");
        h.push("<div class='tpDeBody' id='tpDeBody'></div>");
        h.push("</div>");
        // put the builder into the Tools tab and hide that tab's normal content
        var host = document.getElementById("tpToolsTab") || document.getElementById("tpLeftSidebar");
        $("#tpToolsTabMain").hide();
        if (host) host.insertAdjacentHTML("beforeend", h.join(""));
        $("#tpDeCloseBtn").click(deClose);
    }

    function deGroupCardHtml(which) {
        var isA = (which==="A");
        var col = isA ? DE_A_COL : DE_B_COL;
        var list = isA ? gDe.a : gDe.b;
        // a group is the active click target (highlighted) when selected; Group B
        // in "all other cells" mode can't be a target (nothing to click into)
        var canTarget = isA || gDe.bMode==='pick';
        var isActive = canTarget && gDe.target===which;
        var h=[];
        h.push("<div class='tpDeCard"+(isActive?" tpDeActive":"")+"' data-grp='"+which+"'>");

        // Group B mode toggle — Bootstrap btn-group, matching the site's
        // enriched/depleted markers toggle
        if (!isA) {
            h.push("<div class='btn-group btn-group-xs btn-group-justified' id='tpDeBmode' role='group' style='margin-bottom:9px'>");
            h.push("<div class='btn-group btn-group-xs' role='group'><button type='button' data-mode='rest' class='btn btn-default"+(gDe.bMode==='rest'?' active':'')+"'>All other cells</button></div>");
            h.push("<div class='btn-group btn-group-xs' role='group'><button type='button' data-mode='pick' class='btn btn-default"+(gDe.bMode==='pick'?' active':'')+"'>Pick cell types</button></div>");
            h.push("</div>");
        }

        // header row with live count
        var n = isA ? deGroupCount(gDe.a) : (gDe.bMode==='rest' ? Math.max(0, db.conf.sampleCount - deGroupCount(gDe.a)) : deGroupCount(gDe.b));
        var nonEmpty = isA ? gDe.a.length>0 : (gDe.bMode==='rest' ? gDe.a.length>0 : gDe.b.length>0);
        var warn = (nonEmpty && n>0 && n<25) ? " tpDeWarn" : "";
        var countTxt = nonEmpty ? (deFmt(n)+" cells") : "empty";
        h.push("<div class='tpDeCardHead'>");
        h.push("<span class='tpDeDot' style='background:#"+col+"'></span>");
        h.push("<span class='tpDeCardLabel'>Group "+which+"</span>");
        h.push("<span class='tpDeCount"+warn+"'>"+countTxt+"</span>");
        h.push("</div>");

        if (!isA && gDe.bMode==='rest') {
            h.push("<div class='tpDeRestNote'>Every cell not in Group A, after filters. This is the one-vs-rest marker test.</div>");
            h.push("</div>"); // card
            return h.join("");
        }

        // chips or empty hint
        if (list.length===0) {
            var hint = isActive
                ? "Pick cell types from the list above."
                : "Click here, then pick cell types from the list above.";
            h.push("<div class='tpDeHint'>"+hint+"</div>");
        } else {
            h.push("<div class='tpDeChips'>");
            for (var i=0;i<list.length;i++){
                var k=list[i];
                h.push("<span class='tpDeChip' data-key='"+htmlEscape(k)+"' data-grp='"+which+"' "+
                    "style='background:"+deTint(col,0.06)+";border-color:"+deTint(col,0.25)+"'>");
                h.push("<span class='tpDeChipDot' style='background:#"+deTypeColor(k)+"'></span>");
                h.push("<span>"+htmlEscape(deTypeLabel(k))+"</span>");
                h.push("<span class='tpDeChipN' style='color:"+col+"'>"+deFmt(deTypeCount(k))+"</span>");
                h.push("<span class='tpDeChipX' data-key='"+htmlEscape(k)+"' data-grp='"+which+"' style='color:"+col+"'>&times;</span>");
                h.push("</span>");
            }
            h.push("</div>");
        }

        // filter row (secondary cross-field capability)
        var fields = deMetaEnumFields();
        var fSel = isA ? gDe.aField : gDe.bField;
        var vSel = isA ? gDe.aValues : gDe.bValues;   // selected filter values (array)
        h.push("<div class='tpDeFilterRow' data-grp='"+which+"'>");
        h.push("<select class='tpDeFilterField'><option value=''>No filter</option>");
        for (var j=0;j<fields.length;j++){
            var fn=fields[j].name;
            if (fn===gDe.field) continue;   // no point filtering by the field being compared
            h.push("<option value='"+htmlEscape(fn)+"'"+(fn===fSel?" selected":"")+">"+htmlEscape(fields[j].label||fn)+"</option>");
        }
        h.push("</select>");
        h.push("<select class='tpDeFilterValue'>");
        if (fSel){
            var fi=db.findMetaInfo(fSel);
            h.push("<option value=''>Add value&hellip;</option>");
            var vc=fi.valCounts||[];
            for (var v=0;v<vc.length;v++){
                if (vSel.indexOf(vc[v][0])>-1) continue;   // already added
                h.push("<option value='"+htmlEscape(vc[v][0])+"'>"+htmlEscape(vc[v][0])+"</option>");
            }
        } else {
            h.push("<option value=''>&mdash;</option>");
        }
        h.push("</select>");
        h.push("</div>");
        // selected filter values as removable chips (multiple allowed)
        if (fSel && vSel.length){
            h.push("<div class='tpDeFilterChips' data-grp='"+which+"'>");
            for (var vi=0; vi<vSel.length; vi++)
                h.push("<span class='tpDeFilterChip'>"+htmlEscape(vSel[vi])+
                       "<span class='tpDeFilterChipX' data-grp='"+which+"' data-idx='"+vi+"'>&times;</span></span>");
            h.push("</div>");
        }

        h.push("</div>"); // card
        return h.join("");
    }

    function deTint(hex, frac) {
        /* mix a hex color 'frac' of the way from white, for chip backgrounds */
        var r=parseInt(hex.substr(0,2),16), g=parseInt(hex.substr(2,2),16), b=parseInt(hex.substr(4,2),16);
        r=Math.round(255+(r-255)*frac); g=Math.round(255+(g-255)*frac); b=Math.round(255+(b-255)*frac);
        return "rgb("+r+","+g+","+b+")";
    }

    function deRenderBody() {
        if (!gDe.active) return;
        var body = document.getElementById("tpDeBody");
        if (!body) return;
        var h=[];
        // which metadata field to compare on — any enum field, including custom
        // annotations. Switching it recolors the map so its values become the
        // legend you assign A/B from.
        var efields = deMetaEnumFields();
        if (efields.length){
            h.push("<div class='tpDeFieldRow'>");
            h.push("<span class='tpDeFieldLabel'>Compare by</span>");
            h.push("<select class='tpDeField' id='tpDeField'>");
            for (var ei=0; ei<efields.length; ei++){
                var ef=efields[ei];
                h.push("<option value='"+htmlEscape(ef.name)+"'"+(ef.name===gDe.field?" selected":"")+">"+htmlEscape(ef.label||ef.name)+"</option>");
            }
            h.push("</select></div>");
        }
        // which group legend clicks go to (clear indication + control)
        h.push("<div class='tpDeTargetRow'>");
        h.push("<span class='tpDeTargetLabel'>Add to:</span>");
        h.push("<div class='btn-group btn-group-xs' id='tpDeTarget' role='group'>");
        h.push("<button type='button' data-grp='A' class='btn btn-default"+(gDe.target==='A'?' active':'')+"'>Group A</button>");
        h.push("<button type='button' data-grp='B' class='btn btn-default"+(gDe.target==='B'?' active':'')+"'>Group B</button>");
        h.push("</div></div>");
        // clickable list of the field's values, right here next to the A/B toggle
        // (so assignment doesn't require the far-right legend)
        h.push(deValueListHtml());
        // Group A card
        h.push(deGroupCardHtml("A"));
        // swap
        h.push("<div class='tpDeSwap'><span class='tpDeSwapLine'></span>"+
               "<button class='tpDeSwapBtn' id='tpDeSwap'>&#8645; swap</button>"+
               "<span class='tpDeSwapLine'></span></div>");
        // Group B card
        h.push(deGroupCardHtml("B"));

        // test settings (collapsed by default)
        var testName = {auto:"automatic", wilcox:"wilcox", ttest:"t-test"}[gDe.test] || gDe.test;
        var sum = testName+" &middot; |lfc|&ge;"+gDe.lfcCut+" &middot; p<"+gDe.padjCut;
        h.push("<div class='tpDeCard tpDeSettings'>");
        h.push("<div class='tpDeSettingsHead' id='tpDeSettingsHead'><b>Test settings</b><span class='tpDeSummary'>"+sum+"</span></div>");
        if (gDe.paramsOpen) {
            h.push("<div class='tpDeSettingsBody'>");
            // the tests runDeJob knows (METHODS, plus "auto"); see de/README.md
            h.push(deSetRow("Test","<select id='tpDeTest'>"+
                deOpt("auto","Automatic",gDe.test)+
                deOpt("wilcox","Wilcoxon rank-sum",gDe.test)+
                deOpt("ttest","t-test (Welch)",gDe.test)+"</select>"));
            h.push(deSetRow("Min. log₂ fold change","<input id='tpDeLfc' type='number' step='0.1' value='"+gDe.lfcCut+"'>"));
            h.push(deSetRow("Adjusted p cutoff","<input id='tpDePadj' type='number' step='0.01' value='"+gDe.padjCut+"'>"));
            h.push(deSetRow("Min. fraction expressing","<input id='tpDeMinPct' type='number' step='0.05' value='"+gDe.minPct+"'>"));
            h.push(deSetRow("Subsample per group","<input id='tpDeSub' type='number' step='500' value='"+gDe.subsample+"'>"));
            h.push("<div class='tpDeFoot'>Automatic uses a t-test on very large datasets when both groups are "+
                   "values of one field, which takes seconds. Otherwise it uses Wilcoxon. "+
                   "Benjamini-Hochberg correction across all tested genes.</div>");
            h.push("</div>");
        }
        h.push("</div>");

        // validation banner
        var msg = deValidate();
        if (msg) h.push("<div class='tpDeBanner'>"+msg+"</div>");

        // run row
        var runDisabled = (msg || gDe.running) ? " disabled" : "";
        var runLabel = gDe.running ? "Running…" : "Run comparison";
        h.push("<div class='tpDeRunRow'>");
        h.push("<button class='tpDeRun' id='tpDeRun'"+runDisabled+">"+runLabel+"</button>");
        h.push("<button class='tpDeReset' id='tpDeReset'>Reset</button>");
        h.push("</div>");

        // comparison lists as collapsible sections: Saved (persistent, signed in)
        // and Recent (this session). Both shown for a signed-in user.
        if (isLoggedIn() && gDe.saved.length)
            h.push(deListSection("saved", "Saved comparisons", gDe.savedOpen, deSavedRowsHtml()));
        if (gDe.history.length)
            h.push(deListSection("recent", "Recent comparisons", gDe.recentOpen, deRecentRowsHtml()));

        body.innerHTML = h.join("");
        deWireBody();
    }

    function deSetRow(label, control){ return "<div class='tpDeSetRow'><label>"+label+"</label>"+control+"</div>"; }
    function deOpt(val,label,cur){ return "<option value='"+val+"'"+(val===cur?" selected":"")+">"+label+"</option>"; }

    function deWireBody() {
        $("#tpDeField").change(function(){ deSetField($(this).val()); });
        // value list: filter narrows it (re-render only the list, keep input focus);
        // clicking a value assigns it to the active group
        $("#tpDeValFilter").on("input", function(){
            gDe.valFilter = this.value;
            $("#tpDeValList").html(deValueRowsHtml());
            deWireValueRows();
        });
        deWireValueRows();
        $("#tpDeSettingsHead").click(function(){ gDe.paramsOpen=!gDe.paramsOpen; deRenderBody(); });
        $("#tpDeRun").click(deRun);
        $("#tpDeReset").click(deReset);
        $("#tpDeSwap").click(deSwap);

        // target group selector: which group legend clicks assign to
        $("#tpDeTarget button").click(function(){
            deSetTarget($(this).data("grp"));
        });
        // clicking a group card also makes it the active target, and brings the
        // value list (which now assigns to that group) into view
        $("#tpDeBody .tpDeCard[data-grp]").click(function(ev){
            if ($(ev.target).closest("button, select, .tpDeChipX, .btn-group").length) return;
            deSetTarget($(this).data("grp"));
            var vh=document.querySelector("#tpDeBody .tpDeValHead");
            if (vh) vh.scrollIntoView({block:"nearest", behavior:"smooth"});
        });

        // Group B mode toggle (rest / pick)
        $("#tpDeBmode button").click(function(){
            var m=$(this).data("mode");
            if (m==='rest'){ gDe.bMode='rest'; if (gDe.target==='B') gDe.target='A'; }
            else { gDe.bMode='pick'; gDe.target='B'; }
            deRefreshLegendMarks(); deRenderBody(); deRecolorPlot();
        });

        // chip remove
        $("#tpDeBody .tpDeChipX").click(function(ev){
            ev.stopPropagation();
            var k=parseInt($(this).data("key")), grp=$(this).data("grp");
            deRemoveType(k, grp);
        });

        // filters (multi-value: the dropdown adds a value, chips remove them)
        $("#tpDeBody .tpDeFilterField").change(function(){
            var grp=$(this).closest(".tpDeFilterRow").data("grp"); var val=this.value;
            if (grp==="A"){ gDe.aField=val; gDe.aValues=[]; } else { gDe.bField=val; gDe.bValues=[]; }
            deRenderBody();
        });
        $("#tpDeBody .tpDeFilterValue").change(function(){
            var grp=$(this).closest(".tpDeFilterRow").data("grp"); var val=this.value;
            if (!val) return;
            var arr = (grp==="A") ? gDe.aValues : gDe.bValues;
            if (arr.indexOf(val)===-1) arr.push(val);
            deRenderBody();
        });
        $("#tpDeBody .tpDeFilterChipX").click(function(ev){
            ev.stopPropagation();
            var grp=$(this).data("grp"), idx=parseInt($(this).data("idx"));
            (grp==="A" ? gDe.aValues : gDe.bValues).splice(idx,1);
            deRenderBody();
        });

        // settings inputs -> state
        $("#tpDeTest").change(function(){ gDe.test=this.value; });
        $("#tpDeLfc").change(function(){ gDe.lfcCut=parseFloat(this.value)||0; });
        $("#tpDePadj").change(function(){ gDe.padjCut=parseFloat(this.value)||0.05; });
        $("#tpDeMinPct").change(function(){ gDe.minPct=parseFloat(this.value)||0; });
        $("#tpDeSub").change(function(){ gDe.subsample=parseInt(this.value)||5000; });

        // recent
        $("#tpDeBody .tpDeRecent").click(function(){
            var e=gDe.history[parseInt($(this).data("idx"))];
            if (!e) return;
            // restore that comparison's groups and re-open its results (all recent
            // comparisons are for the current dataset — history is cleared on
            // dataset switch). No re-run: the stored results are shown as-is.
            gDe.a=e.snap.a.slice(); gDe.b=e.snap.b.slice(); gDe.bMode=e.snap.bMode; gDe.target='A';
            deRefreshLegendMarks(); deRenderBody(); deRecolorPlot();
            if (e.results){ gDe.results=e.results; gDe.selectedGene=null;
                gDe.geneFilter=''; gDe.side='all'; gDe.sortKey='auc'; gDe.sortDir=-1;
                deShowResults(); }
        });

        // collapsible section headers (Saved / Recent)
        $("#tpDeBody .tpDeListHead").click(function(){
            var sec=$(this).data("sec");
            if (sec==="saved") gDe.savedOpen=!gDe.savedOpen;
            else if (sec==="recent") gDe.recentOpen=!gDe.recentOpen;
            deRenderBody();
        });

        // saved comparisons: open on row click; share / delete on their controls
        $("#tpDeBody .tpDeSaved .tpDeSavedMain").click(function(){
            deOpenSaved(parseInt($(this).closest(".tpDeSaved").data("id")));
        });
        $("#tpDeBody .tpDeSavedShare").click(function(ev){ ev.stopPropagation();
            deShareSaved(parseInt($(this).closest(".tpDeSaved").data("id"))); });
        $("#tpDeBody .tpDeSavedDel").click(function(ev){ ev.stopPropagation();
            deDeleteSaved(parseInt($(this).closest(".tpDeSaved").data("id"))); });
    }

    // ---- group assignment ----------------------------------------------

    function deToggleType(intKey, group) {
        var inA = gDe.a.indexOf(intKey)>-1, inB = gDe.b.indexOf(intKey)>-1;
        if (group==='A') {
            if (inB) gDe.b.splice(gDe.b.indexOf(intKey),1);
            if (inA) gDe.a.splice(gDe.a.indexOf(intKey),1);
            else gDe.a.push(intKey);
        } else {
            gDe.bMode='pick'; // assigning to B leaves rest mode
            if (inA) gDe.a.splice(gDe.a.indexOf(intKey),1);
            if (inB) gDe.b.splice(gDe.b.indexOf(intKey),1);
            else gDe.b.push(intKey);
        }
        deRefreshLegendMarks(); deRenderBody(); deRecolorPlot();
    }

    function deRemoveType(intKey, group) {
        var list = (group==='A') ? gDe.a : gDe.b;
        var i=list.indexOf(intKey); if (i>-1) list.splice(i,1);
        deRefreshLegendMarks(); deRenderBody(); deRecolorPlot();
    }

    function deSwap() {
        var a=gDe.a, b=gDe.b;
        if (gDe.bMode==='rest') {
            // materialize the complement of A into an explicit list, then swap
            var all=[]; var vc=gDe.metaInfo.valCounts||[];
            for (var k=0;k<vc.length;k++) if (vc[k][1]>0 && a.indexOf(k)===-1) all.push(k);
            gDe.b=a; gDe.a=all; gDe.bMode='pick';
        } else {
            gDe.a=b; gDe.b=a;
        }
        var af=gDe.aField, av=gDe.aValues; gDe.aField=gDe.bField; gDe.aValues=gDe.bValues; gDe.bField=af; gDe.bValues=av;
        deRefreshLegendMarks(); deRenderBody(); deRecolorPlot();
    }

    function deReset() {
        gDe.a=[]; gDe.b=[]; gDe.bMode='rest'; gDe.target='A';
        gDe.aField=''; gDe.bField=''; gDe.aValues=[]; gDe.bValues=[];
        deUpdateLegendHint();
        gDe.results=null; deCloseResults(); deClearGene(true);
        deRefreshLegendMarks(); deRenderBody(); deRecolorPlot();
    }

    // ---- legend augmentation (§2) --------------------------------------

    function deAugmentLegend() {
        if (!gDe.active) return;
        if (!gLegend || gLegend.type!=="meta" || !gLegend.metaInfo || gLegend.metaInfo.name!==gDe.field) return;

        // header hint telling the user which group a click assigns to
        if (!document.getElementById("tpDeLegHint")) {
            var title=document.getElementById("tpLegendTitle");
            if (title) title.insertAdjacentHTML("afterend",
                "<div id='tpDeLegHint' style='font-size:10.5px;padding:1px 0 3px'></div>");
        }
        deUpdateLegendHint();

        // Membership tint per row (no per-row buttons — the 4-column grid legend
        // clips extra items; assignment is by clicking the row into the active
        // group). Swallow the row's mouseup so the normal legend select doesn't
        // fire onSelChange -> activateTab("meta") and yank us off the Tools tab.
        var aset=new Set(gDe.a), bset=new Set(gDe.b);
        var rows=document.querySelectorAll('#tpLegendRows .tpLegend');
        rows.forEach(function(row){
            var intKey=parseInt(row.id.split("_")[1]);
            row.classList.toggle('tpDeRowA', aset.has(intKey));
            row.classList.toggle('tpDeRowB', bset.has(intKey));
            row.style.cursor = "pointer";
            row.addEventListener('mouseup', function(e){
                if (!gDe.active) return;
                e.stopImmediatePropagation(); e.preventDefault();
                deToggleType(intKey, gDe.target);
            }, true);
        });
    }

    function deUpdateLegendHint() {
        var el=document.getElementById("tpDeLegHint");
        if (!el) return;
        var col = gDe.target==='A' ? DE_A_COL : DE_B_COL;
        el.innerHTML = "Click a cell type &rarr; <b style='color:#"+col+"'>Group "+gDe.target+"</b>";
    }

    function deValueRowsHtml() {
        // rows only (so the filter input can re-render the list without losing focus).
        // Sorted by cell count so the biggest/most-relevant values are on top — the
        // key to staying usable on fields with many values (e.g. "Sub Cell Type").
        var mi = gDe.metaInfo;
        if (!mi || !mi.valCounts) return "";
        var aset = new Set(gDe.a), bset = new Set(gDe.b);
        var rows = [];
        for (var k=0; k<mi.valCounts.length; k++)
            rows.push({ key:k, label:deTypeLabel(k), count:deTypeCount(k) });
        rows.sort(function(x,y){ return y.count - x.count; });
        var filt = (gDe.valFilter||"").toLowerCase();
        var h = [], shown = 0;
        for (var i=0;i<rows.length;i++){
            var r=rows[i];
            if (filt && r.label.toLowerCase().indexOf(filt)===-1) continue;
            var inA=aset.has(r.key), inB=bset.has(r.key);
            var tint = inA ? deTint(DE_A_COL,0.85) : (inB ? deTint(DE_B_COL,0.85) : "");
            h.push("<div class='tpDeValRow"+((inA||inB)?" tpDeValOn":"")+"' data-key='"+r.key+"'"+
                   (tint?" style='background:"+tint+"'":"")+">");
            h.push("<span class='tpDeValDot' style='background:#"+deTypeColor(r.key)+"'></span>");
            h.push("<span class='tpDeValLbl' title='"+htmlEscape(r.label)+"'>"+htmlEscape(r.label)+"</span>");
            h.push("<span class='tpDeValN'>"+deFmt(r.count)+"</span>");
            if (inA)      h.push("<span class='tpDeValBadge' style='background:#"+DE_A_COL+"'>A</span>");
            else if (inB) h.push("<span class='tpDeValBadge' style='background:#"+DE_B_COL+"'>B</span>");
            else          h.push("<span class='tpDeValBadge tpDeValBadgeEmpty'></span>");
            h.push("</div>");
            shown++;
        }
        if (shown===0) h.push("<div class='tpDeValEmpty'>No matches</div>");
        return h.join("");
    }

    function deValueListHtml() {
        var mi = gDe.metaInfo;
        if (!mi || !mi.valCounts || !mi.valCounts.length) return "";
        var tcol = gDe.target==='A' ? DE_A_COL : DE_B_COL;
        return "<div class='tpDeValHead'>"+
               "<span class='tpDeValTo' style='color:#"+tcol+"'>Adding to Group "+gDe.target+"</span>"+
               "<span class='tpDeValTot'>"+mi.valCounts.length+" types</span>"+
               "</div>"+
               "<input class='tpDeValFilter' id='tpDeValFilter' placeholder='Filter "+
                    htmlEscape(mi.label||mi.name)+"…' value='"+htmlEscape(gDe.valFilter||"")+"'>"+
               "<div class='tpDeValList' id='tpDeValList' style='border-left:3px solid #"+tcol+"'>"+
                    deValueRowsHtml()+"</div>";
    }

    function deWireValueRows() {
        $("#tpDeBody .tpDeValRow").click(function(){
            var st = $("#tpDeValList").scrollTop();       // keep the scroll position
            deToggleType(parseInt($(this).data("key")), gDe.target);
            $("#tpDeValList").scrollTop(st);
        });
    }

    function deSetTarget(grp) {
        if (grp==='B' && gDe.bMode==='rest') gDe.bMode='pick'; // can't add to "all other cells"
        gDe.target = grp;
        deUpdateLegendHint();
        deRefreshLegendMarks(); deRenderBody(); deRecolorPlot();
    }

    function deRefreshLegendMarks() {
        var aset=new Set(gDe.a), bset=new Set(gDe.b);
        document.querySelectorAll('#tpLegendRows .tpLegend').forEach(function(row){
            var k=parseInt(row.id.split("_")[1]);
            row.classList.toggle('tpDeRowA', aset.has(k));
            row.classList.toggle('tpDeRowB', bset.has(k));
            var a=row.querySelector('.tpDeLegA'), b=row.querySelector('.tpDeLegB');
            if (a) a.classList.toggle('tpDeOn', aset.has(k));
            if (b) b.classList.toggle('tpDeOn', bset.has(k));
        });
    }

    // ---- plot recolor by group (§3) ------------------------------------

    function deRecolorPlot() {
        if (!gDe.active) return;
        var mi=gDe.metaInfo;
        var hasA=gDe.a.length>0;
        var hasB=(gDe.bMode==='rest') ? hasA : gDe.b.length>0;

        if (!mi.arr) { db.loadMetaVec(mi, function(arr){ mi.arr=arr; deRecolorPlot(); }); return; }

        if (!hasA && !hasB) {
            // nothing assigned -> keep the normal cell-type coloring
            renderer.setColorArr(mi.arr);
            renderer.setColors(legendGetColors(gLegend.rows));
            renderer.drawDots();
            return;
        }

        var aset=new Set(gDe.a), bset=new Set(gDe.b);
        var arr=mi.arr, n=arr.length, colArr=new Uint8Array(n);
        for (var i=0;i<n;i++){
            var t=arr[i];
            if (aset.has(t)) colArr[i]=0;
            else if (gDe.bMode==='rest') colArr[i]= hasA ? 1 : 2;
            else if (bset.has(t)) colArr[i]=1;
            else colArr[i]=2;
        }
        renderer.setColorArr(colArr);
        renderer.setColors([DE_A_COL, DE_B_COL, DE_NEUTRAL]);
        renderer.drawDots();
    }

    // ---- validation (§7) -----------------------------------------------

    function deValidate() {
        if (gDe.a.length===0) return "Add at least one cell type to Group A.";
        if (gDe.bMode==='pick' && gDe.b.length===0)
            return "Add at least one cell type to Group B, or switch B to all other cells.";
        var overlap=gDe.a.filter(function(k){ return gDe.b.indexOf(k)>-1; });
        if (overlap.length) return "The same cell type is in both groups: "+htmlEscape(overlap.map(deTypeLabel).join(", "))+".";
        var nA=deGroupCount(gDe.a);
        if (nA>0 && nA<25) return "Group A has only "+nA+" cells. At least 25 are needed for a stable rank-sum test.";
        var nB=(gDe.bMode==='rest') ? Math.max(0, db.conf.sampleCount-nA) : deGroupCount(gDe.b);
        if (gDe.bMode==='pick' && nB>0 && nB<25) return "Group B has only "+nB+" cells. At least 25 are needed for a stable rank-sum test.";
        return null;
    }

    // ---- run + compute seam (§4) ---------------------------------------

    function deComparisonTitle() {
        function lab(list){
            if (!list.length) return "";
            var names=list.map(deTypeLabel);
            return names.length<=2 ? names.join(" + ") : (names[0]+" +"+(names.length-1)+" more");
        }
        var aLab=lab(gDe.a); if (gDe.aValues.length) aLab+=" · "+gDe.aValues.join("/");
        var bLab=(gDe.bMode==='rest') ? "All other cells" : lab(gDe.b);
        if (gDe.bMode!=='rest' && gDe.bValues.length) bLab+=" · "+gDe.bValues.join("/");
        return aLab+"  vs  "+bLab;
    }

    function deIsCustomField() {
        return !!(gDe.metaInfo && gDe.metaInfo.isCustom);
    }

    function deValuesToCellIds(intKeys) {
        // Custom-annotation fields don't exist in the dataset's meta.tsv, so the
        // worker can't resolve them by name. Resolve the selected values to the
        // actual cell barcodes here (mi.arr is the per-cell value vector, the same
        // one deRecolorPlot uses; db.cellIds are the barcodes, i.e. the meta.tsv
        // key column). deEnsureCellData guarantees both are loaded before this runs.
        var arr=gDe.metaInfo.arr, want=new Set(intKeys), ids=db.cellIds, out=[];
        for (var i=0;i<arr.length;i++)
            if (want.has(arr[i])) out.push(ids[i]);
        return out;
    }

    function deBuildSpec() {
        var custom = deIsCustomField();
        function grp(list, filtField, filtVals) {
            var filter = (filtField && filtVals.length) ? {field:filtField, values:filtVals.slice()} : null;
            // real metadata field -> field+values (worker resolves via meta.tsv);
            // custom field -> explicit barcodes (worker's cellIds selector)
            return custom ? { ids: deValuesToCellIds(list), filter: filter }
                          : { values: list.map(deTypeLabel), filter: filter };
        }
        var dsName = db.name || (db.conf && db.conf.name);
        return {
            dataset: dsName,
            // absolute dataset URL so the (possibly off-host) DE worker can fetch
            // the served expression files over HTTP — see deCache.py on the server
            dataUrl: cbUtil.absDataUrl([dsName]),
            field: gDe.field,
            groupA: grp(gDe.a, gDe.aField, gDe.aValues),
            groupB: gDe.bMode==='rest' ? "rest" : grp(gDe.b, gDe.bField, gDe.bValues),
            test: gDe.test, minPct: gDe.minPct, subsample: gDe.subsample,
            lfcCut: gDe.lfcCut, padjCut: gDe.padjCut
        };
    }

    function deEnsureCellData(onReady) {
        // For a custom field, deBuildSpec needs the field's per-cell vector and the
        // cell barcodes; load them (once) before building the spec. No-op — and
        // synchronous — for real metadata fields, which resolve server-side.
        if (!deIsCustomField()) { onReady(); return; }
        var mi=gDe.metaInfo;
        function haveIds(){ if (db.cellIds) onReady(); else db.loadCellIds(null, function(){ onReady(); }); }
        if (mi.arr) haveIds();
        else db.loadMetaVec(mi, function(arr){ mi.arr=arr; haveIds(); });
    }

    function deRun() {
        if (deValidate() || gDe.running) return;
        cbTimingGroup("de");               // a DE run is its own group on the debug bar
        deEnsureCellData(function(){       // custom fields: load barcodes first
            cbTiming("de cellData");       // ~0 ms unless a custom field needed barcodes
            var spec=deBuildSpec();
            gDe.running=true; gDe.canceled=false;
            deRenderBody();       // reflect Running… + disabled button
            deShowRunning();
            cbTiming("de submit");         // spec build + the Running… repaint
            deSubmitJob(spec,
                function(p,label){ deUpdateProgress(p,label); },
                function(result){ if (gDe.canceled) return; gDe.running=false;
                    // result.elapsed is the backend's own runtime, when it reported one
                    cbTiming("de job"+(result.elapsed!=null ? " (server "+result.elapsed+"s)" : ""));
                    deHideRunning(); deOnResults(result, spec); deRenderBody();
                    deNotifyDone(deComparisonTitle(), null); },
                function(err){ gDe.running=false; deHideRunning(); deRenderBody();
                    deNotifyDone(deComparisonTitle(), err);
                    alert("Differential expression failed: "+err); },
                true
            );
        });
    }

    function deTestRan(result, asked) {
        // the test the backend actually ran ("auto" resolves to one of these)
        if (result && result.method==="ttest") return "ttest";
        if (result && result.method==="wilcoxon") return "wilcox";
        return (asked==="ttest") ? "ttest" : "wilcox";
    }

    function deOnResults(result, spec) {
        // snapshot the thresholds at run time so the pop-up can re-filter without a re-run
        gDe.results = {
            genes: deCleanGenes(result.genes), nA: deNum(result.nA, 0), nB: deNum(result.nB, 0),
            aLabel: deComparisonTitle().split("  vs  ")[0],
            bLabel: (gDe.bMode==='rest') ? "All other cells" : deComparisonTitle().split("  vs  ")[1],
            lfcCut: spec.lfcCut, padjCut: spec.padjCut, minPct: spec.minPct,
            test: deTestRan(result, spec.test),
            requested: String(result.requested||spec.test||""), source: String(result.source||""),
            filters: result.filters,   // the gene filters the backend actually applied
            spec: spec                 // the recipe, so the pop-up can Save this comparison
        };
        gDe.sortKey='auc'; gDe.sortDir=-1; gDe.geneFilter=''; gDe.side='all'; gDe.selectedGene=null;

        var sig=deSignificant(gDe.results.genes, gDe.results);
        var title=deComparisonTitle();
        gDe.history.unshift({ title:title, n:sig.length, results:gDe.results,
            snap:{a:gDe.a.slice(), b:gDe.b.slice(), bMode:gDe.bMode} });
        // de-dup by title, keep last 4
        var seen={}; gDe.history=gDe.history.filter(function(e){ if(seen[e.title]) return false; seen[e.title]=1; return true; }).slice(0,4);

        deShowResults();
    }

    /* The single integration point for the DE backend. The endpoint is a
     * SITE-WIDE setting, so it comes from cb.conf ("deUrl", exposed as
     * gClientConf["deUrl"]) — the same layer as annotApiBase / showLogin — not
     * from a dataset's dataset.json. window.cbDeUrl is a local-dev override.
     * If set, POST the spec and poll for status/results (see
     * plans/differential-expression.md, three-tier flow). Otherwise fall back
     * to a clearly-labelled client-side placeholder that stages progress and
     * synthesizes statistics over the dataset's REAL gene symbols, so the whole
     * UI flow — running → results → gene select → recolor — works before the
     * backend is deployed. Only the DE statistics are placeholder; the genes
     * and their expression coloring are real. */
    function deSubmitJob(spec, onProgress, onDone, onErr, remember) {
        var url = deUrl();
        if (url) { deSubmitJobHttp(url, spec, onProgress, onDone, onErr, remember); return; }
        deSubmitJobStub(spec, onProgress, onDone);
    }

    function deUrl() {
        return (typeof gClientConf !== "undefined" && gClientConf && gClientConf["deUrl"]) || window.cbDeUrl || null;
    }

    function deSubmitJobHttp(url, spec, onProgress, onDone, onErr, remember) {
        // POST spec -> {jobId}; then poll url?jobId=... every 2s until done/failed.
        // gen ties this run to the page state: a newer run or a dataset change
        // bumps gDe.runGen, and this run's callbacks then stop quietly.
        // remember: keep the jobId in localStorage so a reload can pick it up.
        var gen = ++gDe.runGen, t0 = Date.now();
        fetch(url, {method:"POST", headers:{"Content-Type":"application/json"}, body:JSON.stringify(spec)})
            .then(function(r){ return r.json(); })
            .then(function(sub){
                if (gen!==gDe.runGen) return;
                // a refusal (queue full, bad request) carries its reason in .error
                if (!sub || !sub.jobId) throw new Error((sub && sub.error) || "no jobId returned");
                gDe.jobId = sub.jobId;    // so Cancel can tell the backend to stop it
                if (remember) deRememberJob(sub.jobId, spec);
                dePollJob(url, sub.jobId, gen, t0, onProgress, onDone, onErr);
            }).catch(function(e){ if (gen===gDe.runGen) onErr((e && e.message) || ""+e); });
    }

    function dePollJob(url, jobId, gen, t0, onProgress, onDone, onErr) {
        // Ask for the job's status every 2 s until it ends. A finished job is
        // reported even if t0 is long ago (a reload reattaching to it); only a job
        // still waiting or running after DE_POLL_MAX_MS is given up on.
        var poll=function(){
            if (gDe.canceled || gen!==gDe.runGen) return;
            fetch(url+"?jobId="+encodeURIComponent(jobId))
                .then(function(r){ return r.json(); })
                .then(function(st){
                    if (gDe.canceled || gen!==gDe.runGen) return;
                    // elapsed is the worker's own runtime; the debug bar shows it
                    // next to the round trip
                    if (st.status==="done") {
                        gDe.jobId=null; deForgetJob(jobId);
                        onDone({genes:st.result.genes, nA:st.result.n_pop1, nB:st.result.n_pop2, filters:st.result.filters, elapsed:st.elapsed,
                                method:st.result.method, requested:st.result.requested, source:st.result.source});
                    }
                    else if (st.status==="failed" || st.status==="canceled") {
                        gDe.jobId=null; deForgetJob(jobId); onErr(st.error||st.status);
                    }
                    else if (Date.now()-t0 > DE_POLL_MAX_MS) {
                        gDe.jobId=null; deForgetJob(jobId);
                        onErr("no result after "+Math.round(DE_POLL_MAX_MS/60000)+" minutes, stopped waiting");
                    }
                    else {
                        var label = st.stage || "running";
                        if (st.step && st.nSteps) label = "Step "+st.step+" of "+st.nSteps+": "+label;
                        onProgress(st.progress!=null ? st.progress*100 : null, label);
                        setTimeout(poll, 2000);
                    }
                }).catch(function(e){ if (gen===gDe.runGen) onErr(""+e); });
        };
        poll();
    }

    // ---- a running comparison survives a reload, and says when it's done -----
    // The job keeps running on the server when the tab is closed or reloaded, and
    // its result stays there for days. Remember the jobId per dataset in
    // localStorage, and when the dataset is opened again, pick the job back up.

    var DE_PENDING_KEY = "cbDePendingJobs";
    var DE_PENDING_MAX_MS = 6*24*60*60*1000;   // the server keeps results 7 days

    function dePendingLoad() {
        try {
            var o=JSON.parse(localStorage.getItem(DE_PENDING_KEY) || "{}");
            return (o && typeof o==="object") ? o : {};
        } catch(e) { return {}; }
    }
    function dePendingSave(o) {
        try {
            if (Object.keys(o).length) localStorage.setItem(DE_PENDING_KEY, JSON.stringify(o));
            else localStorage.removeItem(DE_PENDING_KEY);
        } catch(e) {}
    }
    function deRememberJob(jobId, spec) {
        var title=deComparisonTitle(), parts=title.split("  vs  ");
        // the full spec lets Save work on a reattached result; skip it when it
        // carries thousands of cell ids (a custom field), to keep storage small
        var full=JSON.stringify(spec);
        var o=dePendingLoad();
        o[spec.dataset]={ jobId:jobId, started:Date.now(), title:title,
            aLabel:parts[0], bLabel:(gDe.bMode==='rest') ? "All other cells" : (parts[1]||"B"),
            lfcCut:spec.lfcCut, padjCut:spec.padjCut, minPct:spec.minPct, test:spec.test,
            spec:(full.length < 20000 ? spec : null) };
        // keep the five newest
        var keys=Object.keys(o).sort(function(a,b){ return o[b].started-o[a].started; });
        keys.slice(5).forEach(function(k){ delete o[k]; });
        dePendingSave(o);
    }
    function deForgetJob(jobId) {
        if (!jobId) return;
        var o=dePendingLoad(), changed=false;
        Object.keys(o).forEach(function(k){ if (o[k] && o[k].jobId===jobId) { delete o[k]; changed=true; } });
        if (changed) dePendingSave(o);
    }

    function deResumePending() {
        /* On opening a dataset: if a comparison on it was still running when this
         * page was last closed or reloaded, show its progress again, or its
         * results if it has finished since. */
        var url=deUrl(), name=db.name || (db.conf && db.conf.name);
        if (!url || !name || gDe.running) return;
        var o=dePendingLoad(), it=o[name];
        if (!it || typeof it.jobId!=="string") return;
        if (!(Date.now()-it.started < DE_PENDING_MAX_MS)) { delete o[name]; dePendingSave(o); return; }
        gDe.running=true; gDe.canceled=false; gDe.jobId=it.jobId;
        deShowRunning();
        deUpdateProgress(null, "Reconnecting to your comparison");
        var gen=++gDe.runGen;
        dePollJob(url, it.jobId, gen, it.started,
            function(p,label){ deUpdateProgress(p,label); },
            function(result){
                if (gDe.canceled) return;
                gDe.running=false; deHideRunning();
                gDe.results={ genes:deCleanGenes(result.genes), nA:deNum(result.nA, 0), nB:deNum(result.nB, 0),
                    aLabel:String(it.aLabel||"A"), bLabel:String(it.bLabel||"B"),
                    lfcCut:deNum(it.lfcCut, 1), padjCut:deNum(it.padjCut, 0.05),
                    minPct:deNum(it.minPct, 0.1), test:deTestRan(result, it.test),
                    requested:String(result.requested||it.test||""), source:String(result.source||""),
                    filters:result.filters, spec:it.spec||null };
                gDe.selectedGene=null; gDe.geneFilter=''; gDe.side='all'; gDe.sortKey='auc'; gDe.sortDir=-1;
                deRenderBody();
                deShowResults();
                deNotifyDone(String(it.title||""), null);
            },
            function(err){
                gDe.running=false; deHideRunning(); deRenderBody();
                // an expired job is simply gone; anything else is worth saying
                if (!/unknown jobId/.test(err)) alert("Your earlier comparison ("+(it.title||"")+") failed: "+err);
            });
    }

    function deNotifyDone(title, err) {
        /* Tell someone who switched to another tab that the comparison ended: mark
         * the tab title until they come back. */
        if (!document.hidden) return;
        var what = err ? "Comparison failed" : "Comparison finished";
        if (!gDe.origTitle) gDe.origTitle=document.title;
        document.title=(err ? "\u2716 " : "\u2714 ")+what+" \u2013 "+gDe.origTitle;
        var restore=function(){
            if (document.hidden) return;
            if (gDe.origTitle) { document.title=gDe.origTitle; gDe.origTitle=null; }
            document.removeEventListener("visibilitychange", restore);
        };
        document.addEventListener("visibilitychange", restore);
    }

    function deHash(str){ var h=2166136261>>>0; for(var i=0;i<str.length;i++){ h^=str.charCodeAt(i); h=Math.imul(h,16777619); } return (h>>>0)/4294967296; }

    function deSubmitJobStub(spec, onProgress, onDone) {
        var stages=[["Preparing matrix",6],["Subsampling cells",22],["Filtering genes by detection rate",46],
                    ["Computing rank-sum statistics",74],["Benjamini-Hochberg correction",94]];
        var i=0;
        (function step(){
            if (gDe.canceled) return;
            if (i<stages.length){ onProgress(stages[i][1], stages[i][0]); i++; setTimeout(step, 300); return; }
            onProgress(100, "done");
            // synthesize over real genes
            var ids=db.allGeneIds ? db.allGeneIds() : [];
            var cap=Math.min(ids.length, 1500);
            var aLabel=deComparisonTitle().split("  vs  ")[0], bLabel=deComparisonTitle().split("  vs  ")[1];
            var genes=[];
            for (var g=0; g<cap; g++){
                var info=db.getGeneInfo(ids[g]); var sym=info.sym||ids[g];
                var seed=sym+"|"+aLabel+"|"+bLabel;
                var u1=deHash(seed+"1"), u2=deHash(seed+"2"), u3=deHash(seed+"3"), u4=deHash(seed+"4");
                var lfc=Math.round((u1*2-1)*4*100)/100;
                var strength=deHash(seed+"s");
                var negLog = (Math.abs(lfc)>=1) ? (2 + strength*28*Math.abs(lfc)/4) : (strength*2.5);
                var pAdj=Math.pow(10, -negLog); if (pAdj<1e-300) pAdj=1e-300;
                var pctA=Math.round((lfc>0 ? 0.3+u3*0.7 : u3*0.7)*100)/100;
                var pctB=Math.round((lfc<0 ? 0.3+u4*0.7 : u4*0.7)*100)/100;
                // AUC and per-group means, kept consistent with the fake log2FC so
                // the MA plot / AUC column look sensible (real values come from the
                // backend). meanA = meanB * 2^lfc; AUC>0.5 when up in A.
                var meanB=Math.round((0.2 + u2*3)*100)/100;
                var meanA=Math.round(Math.min(60, meanB*Math.pow(2, lfc))*100)/100;
                var auc=Math.max(0.02, Math.min(0.98, 0.5 + lfc*0.11 + (u4-0.5)*0.08));
                auc=Math.round(auc*1000)/1000;
                genes.push({symbol:sym, log2FC:lfc, pAdj:pAdj, pctA:pctA, pctB:pctB, auc:auc, meanA:meanA, meanB:meanB});
            }
            var nA=deGroupCount(gDe.a);
            var nB=(gDe.bMode==='rest') ? Math.max(0, db.conf.sampleCount-nA) : deGroupCount(gDe.b);
            setTimeout(function(){ if(!gDe.canceled) onDone({genes:genes, nA:nA, nB:nB}); }, 250);
        })();
    }

    // running overlay
    function deShowRunning() {
        deHideRunning();
        var r=deCanvasRect();
        var h="<div id='tpDeRunning' style='left:"+r.left+"px;top:"+r.top+"px;width:"+r.width+"px;height:"+r.height+"px'>"+
            "<div class='tpDeRunCard'>"+
            "<div class='tpDeRunTop'><span id='tpDeSpinner'></span><span>Running differential expression</span></div>"+
            "<div class='tpDeProgTrack'><div class='tpDeProgFill' id='tpDeProgFill'></div></div>"+
            "<div class='tpDeStage' id='tpDeStage'>queued</div>"+
            "<div class='tpDeCancel'><button id='tpDeCancel'>Cancel</button></div>"+
            "</div></div>";
        document.body.insertAdjacentHTML("beforeend", h);
        $("#tpDeCancel").click(deCancelJob);

    }

    function deCancelJob(){
        // stop watching locally, and tell the backend to actually stop the job
        // (it kills the running compute, or skips it if not yet started)
        gDe.canceled=true; gDe.running=false;
        var url = deUrl();
        if (url && gDe.jobId)
            fetch(url+"?jobId="+encodeURIComponent(gDe.jobId), {method:"DELETE"}).catch(function(){});
        deForgetJob(gDe.jobId);
        gDe.jobId=null;
        deHideRunning(); deRenderBody();
    }
    function deUpdateProgress(p, label) {
        var fill=document.getElementById("tpDeProgFill"), st=document.getElementById("tpDeStage");
        if (fill && p!==null && p!==undefined) fill.style.width=p+"%";
        else if (fill) fill.style.width="40%"; // indeterminate fallback
        if (st && label) st.textContent=label;
    }
    function deHideRunning(){ var el=document.getElementById("tpDeRunning"); if(el) el.remove(); }

    // ---- results pop-up (§5) — non-modal dialog over the canvas ---------

    function deNum(v, dflt) {
        /* v as a finite number, else dflt */
        var n = Number(v);
        return (v===null || v===undefined || v==="" || !isFinite(n)) ? dflt : n;
    }

    function deCleanGenes(genes) {
        /* Result genes come from the DE backend or, for a saved or shared
         * comparison, from a blob the server stores as-is. Keep only well-formed
         * rows: a non-empty string symbol and numeric statistics. */
        var out=[];
        if (!Array.isArray(genes)) return out;
        for (var i=0;i<genes.length;i++){
            var g=genes[i];
            if (!g || typeof g.symbol!=="string" || !g.symbol) continue;
            var lfc=deNum(g.log2FC, null), padj=deNum(g.pAdj, null);
            if (lfc===null || padj===null) continue;
            out.push({ symbol:g.symbol, log2FC:lfc, pAdj:padj,
                       auc:deNum(g.auc, undefined), meanA:deNum(g.meanA, undefined),
                       meanB:deNum(g.meanB, undefined),
                       pctA:deNum(g.pctA, 0), pctB:deNum(g.pctB, 0) });
        }
        return out;
    }

    function deSignificant(genes, thr) {
        return genes.filter(function(g){
            return Math.abs(g.log2FC)>=thr.lfcCut && g.pAdj<thr.padjCut && Math.max(g.pctA,g.pctB)>=thr.minPct;
        });
    }

    function deShowResults() {
        deCloseResults();
        // a t-test has no AUC; sort those results by adjusted p instead
        if (gDe.results && gDe.results.test==="ttest" && gDe.sortKey==="auc") { gDe.sortKey="padj"; gDe.sortDir=1; }
        var div=document.createElement("div"); div.id="tpDeResults";
        document.body.appendChild(div);
        deRenderResults();
        var r=deCanvasRect();
        var w=Math.min(1040, Math.max(820, r.width-40));
        // in debug mode a bar is pinned to the bottom of the window above everything
        // else, so shrink and lift the dialog to keep its buttons clear. It carries a
        // row per timing run and the DE row already exists by now, so measure it
        // rather than assuming a height.
        var barEl=DEBUG ? document.getElementById("tpDebugBar") : null;
        var barHeight=(barEl && barEl.style.display!=="none") ? barEl.offsetHeight+2 : 0;
        var ht=Math.min(640, Math.max(360, r.height-40-barHeight));
        // Save to account sits next to Download CSV. Shown to everyone so the
        // feature is discoverable, but greyed out when signed out — clicking it
        // then opens the sign-in dialog (deSaveComparison), and the tooltip says so.
        var deButtons=[{ text:"Save to account", click: deSaveComparison },
                       { text:"Download CSV", click: deDownloadCsv }];
        $("#tpDeResults").dialog({
            modal:false, closeOnEscape:true, resizable:true, draggable:true,
            width:w, height:ht, title:"Differential expression results",
            position:{ my:"center", of: renderer.canvas,
                at:(barHeight ? "center center-"+Math.round(barHeight/2) : "center") },
            buttons:deButtons,
            close:function(){ deCloseResults(); }
        });
        if (!isLoggedIn()) {
            $("#tpDeResults").closest(".ui-dialog").find(".ui-dialog-buttonpane button")
                .filter(function(){ return $(this).text()==="Save to account"; })
                .addClass("tpDeBtnDisabled")
                .attr("title", "Sign in to save comparisons to your account");
        }

        // The pop-up is non-modal (so the map recolors when you click a gene), so
        // there is no overlay to catch an outside click. Add one, but keep it open
        // for clicks on the map (#tpMaxPlot) and the builder/sidebar so those stay
        // usable. Deferred so the click that opened it doesn't immediately close it.
        setTimeout(function(){
            $(document).on("mousedown.tpDeOutside", function(ev){
                if (!$("#tpDeResults").length) return;
                var t=$(ev.target);
                if (t.closest(".ui-dialog").length) return;      // inside a jQuery UI dialog
                if (t.closest("#tpMaxPlot").length) return;      // the map + its controls
                if (t.closest("#tpLeftSidebar").length) return;  // the DE builder / sidebar
                deCloseResults();
            });
        }, 0);
        cbTiming("de render");     // volcano plot + gene table + dialog
    }
    function deCloseResults() {
        $(document).off("mousedown.tpDeOutside");
        if ($("#tpDeResults").length && $("#tpDeResults").hasClass("ui-dialog-content"))
            $("#tpDeResults").dialog("destroy");
        $("#tpDeResults").remove();
    }

    // ---- save / load / share saved comparisons -------------------------
    // Persist a comparison to the logged-in user's account: the two population
    // selectors + method/params (the recipe, re-run on open) plus a small cached
    // significant-gene subset (LZString-compressed) for an instant preview. See
    // the cbAnnotServer /api/de/saved endpoints (de_saved.py).


    function deToast(msg){
        // brief, non-blocking confirmation (the Save button sits in the results
        // dialog, so the updated list in the builder is out of view)
        var t=$("<div class='tpDeToast'></div>").text(msg).appendTo("body");
        setTimeout(function(){ t.fadeOut(400, function(){ t.remove(); }); }, 1400);
    }

    function deSavedDate(iso){
        var d=new Date(iso); if (isNaN(d.getTime())) return "";
        try { return d.toLocaleDateString(undefined, {year:"numeric",month:"short",day:"numeric"}); }
        catch(e){ return String(iso).slice(0,10); }
    }

    function deListSection(key, title, open, innerHtml){
        // collapsible header + body, like the "Test settings" section
        var caret = open ? "▾" : "▸";
        var h="<div class='tpDeListSec'>";
        h+="<div class='tpDeListHead' data-sec='"+key+"'><span class='tpDeListCaret'>"+caret+"</span>"+title+"</div>";
        if (open) h+="<div class='tpDeListBody'>"+innerHtml+"</div>";
        h+="</div>";
        return h;
    }

    function deSavedRowsHtml(){
        var h="";
        for (var i=0;i<gDe.saved.length;i++){
            var sv=gDe.saved[i];
            h+="<div class='tpDeSaved' data-id='"+deNum(sv.id, 0)+"'>"
              +"<div class='tpDeSavedMain'><div class='tpDeRecentTitle'>"+htmlEscape(sv.label)+"</div>"
              +"<div class='tpDeRecentSub'>"+deSavedDate(sv.updated_at)+"</div></div>"
              +"<span class='tpDeSavedAct tpDeSavedShare' title='Copy a shareable link'>Share</span>"
              +"<span class='tpDeSavedAct tpDeSavedDel' title='Delete this saved comparison'>&times;</span>"
              +"</div>";
        }
        return h;
    }

    function deRecentRowsHtml(){
        var h="";
        for (var i=0;i<gDe.history.length;i++){
            var e=gDe.history[i];
            h+="<div class='tpDeRecent' data-idx='"+i+"'>"
              +"<div class='tpDeRecentTitle'>"+htmlEscape(e.title)+"</div>"
              +"<div class='tpDeRecentSub'>"+e.n+" significant genes</div>"
              +"</div>";
        }
        return h;
    }

    function deLoadSavedList(){
        // Pull this user's saved comparisons for the current dataset. No-op when
        // signed out — the builder shows in-memory recents in that case.
        if (!isLoggedIn() || !db || !db.name) { gDe.saved=[]; return; }
        $.ajax({ url:cbApiUrl("/api/de/saved/"+cbDatasetPath(db.name)), dataType:"json",
                 xhrFields:{withCredentials:true} })
            .done(function(resp){ gDe.saved=(resp && resp.items) || []; if (gDe.active) deRenderBody(); })
            .fail(function(){ gDe.saved=[]; });
    }

    function deSaveComparison(){
        if (!isLoggedIn()) { showLoginDialog("signin"); return; }
        var res=gDe.results, spec=res && res.spec;
        if (!res || !spec) { alert("Nothing to save yet — run a comparison first."); return; }
        var defLabel=(res.aLabel||"A")+" vs "+(res.bLabel||"B");
        var label=window.prompt("Save this comparison as:", defLabel);
        if (label===null) return;              // cancelled
        label=(label.trim() || defLabel).slice(0,255);

        // cache only the significant genes (what the table shows), compressed
        var sig=deSignificant(res.genes, res);
        var cache={ genes:sig, nA:res.nA, nB:res.nB, aLabel:res.aLabel, bLabel:res.bLabel,
                    lfcCut:res.lfcCut, padjCut:res.padjCut, minPct:res.minPct, test:res.test,
                    filters:res.filters };
        var payload={
            label: label,
            pop1: spec.groupA, pop2: spec.groupB, method: spec.test,
            parameters: { field:spec.field, minPct:spec.minPct, subsample:spec.subsample,
                          lfcCut:spec.lfcCut, padjCut:spec.padjCut },
            results: LZString.compressToBase64(JSON.stringify(cache))
        };
        cbApiPost("/api/de/saved/"+cbDatasetPath(db.name), payload,
            function(){ deLoadSavedList(); deToast("Comparison saved"); },
            function(msg){ alert("Could not save comparison: "+msg); });
    }

    function deSpecFromSaved(it){
        // Rebuild the builder spec from a stored comparison so it can be re-run.
        var p=it.parameters||{};
        return { dataset: db.name||(db.conf&&db.conf.name), field:p.field,
                 groupA: it.pop1, groupB: it.pop2, test: it.method,
                 minPct:p.minPct, subsample:p.subsample, lfcCut:p.lfcCut, padjCut:p.padjCut };
    }

    function deCacheToResults(cache, spec){
        // the cache is whatever the saver sent, so treat every field as untrusted
        var f=cache.filters||{};
        return { genes:deCleanGenes(cache.genes), nA:deNum(cache.nA, 0), nB:deNum(cache.nB, 0),
                 aLabel:String(cache.aLabel||"A"), bLabel:String(cache.bLabel||"B"),
                 lfcCut:deNum(cache.lfcCut, 1), padjCut:deNum(cache.padjCut, 0.05),
                 minPct:deNum(cache.minPct, 0.1), test:String(cache.test||"wilcox"),
                 filters:{ exclude_mito:!!f.exclude_mito, exclude_ribo:!!f.exclude_ribo,
                           exclude_hemo:!!f.exclude_hemo,
                           min_gene_cells:deNum(f.min_gene_cells, null), min_pct:deNum(f.min_pct, null) },
                 spec:spec, cached:true };
    }

    function deShowCachedThenRerun(it, allowRerun){
        var spec=deSpecFromSaved(it), cache=null;
        try { cache=JSON.parse(LZString.decompressFromBase64(it.results)); } catch(e){}
        if (cache){
            gDe.results=deCacheToResults(cache, spec);
            gDe.selectedGene=null; gDe.geneFilter=''; gDe.side='all'; gDe.sortKey='auc'; gDe.sortDir=-1;
            deShowResults();
        }
        if (!allowRerun) return;
        // upgrade the cached preview to the full interactive result in the background
        gDe.canceled=false;
        deSubmitJob(spec, function(){},
            function(result){
                if (!gDe.results) return;
                gDe.results.genes=deCleanGenes(result.genes);
                gDe.results.nA=deNum(result.nA, 0); gDe.results.nB=deNum(result.nB, 0);
                gDe.results.test=deTestRan(result, spec.test);
                gDe.results.requested=String(result.requested||""); gDe.results.source=String(result.source||"");
                gDe.results.cached=false;
                if ($("#tpDeResults").length) deRenderResults();
            },
            function(){ /* backend unavailable: keep the cached preview */ });
    }

    function deOpenSaved(id){
        $.ajax({ url:cbApiUrl("/api/de/saved/item/"+id), dataType:"json", xhrFields:{withCredentials:true} })
            .done(function(resp){ if (resp && resp.item) deShowCachedThenRerun(resp.item, true); })
            .fail(function(){ alert("Could not open that saved comparison."); });
    }

    function deShareSaved(id){
        cbApiPost("/api/de/saved/item/"+id+"/share", {},
            function(resp){
                var url=new URL(window.location.href);
                url.searchParams.set("deShare", resp.token);
                window.prompt("Shareable link (anyone with it can view this comparison):", url.toString());
            },
            function(msg){ alert("Could not create a share link: "+msg); });
    }

    function deDeleteSaved(id){
        if (!window.confirm("Delete this saved comparison?")) return;
        $.ajax({ url:cbApiUrl("/api/de/saved/item/"+id), method:"DELETE", xhrFields:{withCredentials:true} })
            .done(function(){ deLoadSavedList(); })
            .fail(function(){ alert("Could not delete that saved comparison."); });
    }

    function deOpenShared(token){
        // Public read of a shared comparison (?deShare=<token>). Read-only: shows
        // the sharer's cached results, no background re-run.
        if (!cbDeEnabled()) return;
        $.ajax({ url:cbApiUrl("/api/de/saved/shared/"+encodeURIComponent(token)), dataType:"json",
                 xhrFields:{withCredentials:true} })
            .done(function(resp){
                if (!resp || !resp.item) { alert("Shared comparison not found."); return; }
                deShowCachedThenRerun(resp.item, false);
            })
            .fail(function(){ alert("Could not load the shared comparison."); });
    }

    function deRenderResults() {
        var res=gDe.results; if (!res) return;
        var sig=deSignificant(res.genes, res);
        var upA=sig.filter(function(g){return g.log2FC>0;}).length;
        var upB=sig.length-upA;
        var h=[];
        h.push("<div class='tpDeResHead'>");
        h.push("<span class='tpDeResSub'>"+sig.length+" significant &middot; "+upA+" up in A, "+upB+" up in B &middot; n="+deFmt(res.nA)+"/"+deFmt(res.nB)+
               " &middot; "+(res.test==="ttest" ? "t-test" : "Wilcoxon")+"</span>");
        if (res.source==="totals" && res.requested==="auto")
            h.push("<div class='tpDeResNote'>This dataset is large, so these results use a t-test from saved "+
                   "per-group totals over all cells, which takes seconds. To get a Wilcoxon test instead, choose it under "+
                   "Test settings and run the comparison again. That reads the whole matrix and takes a few minutes.</div>");
        h.push("</div>");

        if (sig.length===0) {
            h.push(deEmptyStateHtml(res));
            $("#tpDeResults").html(h.join(""));
            $("#tpDeLoosen").click(deLoosen);
            $("#tpDeEditGroups").click(function(){ deCloseResults(); });
            return;
        }

        h.push("<div id='tpDeResBody'>");
        h.push("<div id='tpDeResTableWrap'>");
        // controls
        // row 1: search box + gene count
        h.push("<div class='tpDeCtrls'>");
        h.push("<input class='tpDeGeneFilter' id='tpDeGeneFilter' placeholder='Filter genes' value='"+htmlEscape(gDe.geneFilter)+"'>");
        h.push("<span class='tpDeGeneCount' id='tpDeGeneCount'></span>");
        h.push("</div>");
        // row 2: All / Up in A / Up in B, below the search box
        h.push("<div class='tpDeCtrls2'>");
        h.push("<span class='btn-group btn-group-xs' id='tpDeSide' role='group'>"+
            "<button type='button' data-side='all' class='btn btn-default"+(gDe.side==='all'?' active':'')+"'>All</button>"+
            "<button type='button' data-side='a' class='btn btn-default"+(gDe.side==='a'?' active':'')+"'>Up in A</button>"+
            "<button type='button' data-side='b' class='btn btn-default"+(gDe.side==='b'?' active':'')+"'>Up in B</button></span>");
        h.push("</div>");
        // results table — Bootstrap .table, like the cluster-markers pop-up
        h.push("<table class='table' id='tpDeTable'><thead><tr>"+
            deHeadCell("name","Gene","","Gene symbol. Click a row to color the map by this gene and see its distribution below.")+
            deHeadCell("lfc","log₂FC","tpDeNum","log₂ fold change of mean expression, A vs B: positive = higher in A, negative = higher in B.")+
            deHeadCell("auc","AUC","tpDeNum","How well this gene alone separates A from B. 0.5 = no difference, 1 = always higher in A, 0 = always higher in B.")+
            deHeadCell("padj","p-adj","tpDeNum","Benjamini-Hochberg adjusted p-value (FDR). With many cells nearly everything is significant, so read it as a ranking more than an exact cutoff.")+
            deHeadCell("meanA","mean A","tpDeNum","Mean expression across the cells in Group A.")+
            deHeadCell("meanB","mean B","tpDeNum","Mean expression across the cells in Group B.")+
            deHeadCell("pctA","pct A","tpDeNum","Fraction of Group A cells in which this gene is detected (non-zero).")+
            deHeadCell("pctB","pct B","tpDeNum","Fraction of Group B cells in which this gene is detected (non-zero).")+
            "</tr></thead><tbody id='tpDeTbody'></tbody></table>");
        h.push("</div>"); // tableWrap
        h.push("<div id='tpDeResVolcano'>"+
            "<div class='tpDeVolHead'>"+
              "<span class='btn-group btn-group-xs' id='tpDePlotToggle' role='group'>"+
                "<button type='button' data-plot='volcano' class='btn btn-default"+(gDe.plotType!=='ma'?' active':'')+"'>Volcano</button>"+
                "<button type='button' data-plot='ma' class='btn btn-default"+(gDe.plotType==='ma'?' active':'')+"'>MA</button>"+
              "</span>"+
              "<span class='tpDeVolHint'>click a point to color the map</span></div>"+
            "<div id='tpDeVolcanoSvg'></div>"+
            "<div class='tpDeVolHead' style='margin-top:10px'><span class='tpDeVolTitle'>Distribution</span></div>"+
            "<div id='tpDeViolin'></div></div>");
        h.push("</div>"); // resBody

        $("#tpDeResults").html(h.join(""));
        activateTooltip("#tpDeTable thead th");
        $("#tpDeGeneFilter").on("input", function(){ gDe.geneFilter=this.value; deRenderTable(); });
        $("#tpDeSide button").click(function(){ gDe.side=$(this).data("side"); deRenderResults(); });
        $("#tpDeResults #tpDeTable thead th").click(function(){
            var k=$(this).data("key");
            if (gDe.sortKey===k) gDe.sortDir=-gDe.sortDir; else { gDe.sortKey=k; gDe.sortDir=1; }
            deRenderResults();
        });
        $("#tpDePlotToggle button").click(function(){ gDe.plotType=$(this).data("plot"); deRenderResults(); });
        deRenderTable();
        deRenderPlot();
        deRenderViolin(gDe.selectedGene);
    }

    function deHeadCell(key,label,cls,tip){
        var on=(gDe.sortKey===key);
        var caret=on ? (gDe.sortDir>0 ? " ▴" : " ▾") : "";
        // NB: the title drives the tooltip; do NOT add the .hasTooltip class here —
        // it is display:inline-flex globally and would break the table layout.
        var titleAttr = tip ? " title=\""+tip+"\" data-placement=\"top\"" : "";
        return "<th data-key='"+key+"' class='"+cls+(on?' tpDeSortOn':'')+"'"+titleAttr+">"+label+caret+"</th>";
    }

    function deFilteredSortedGenes() {
        var res=gDe.results; var sig=deSignificant(res.genes, res);
        var rows=sig;
        if (gDe.side==='a') rows=rows.filter(function(g){return g.log2FC>0;});
        else if (gDe.side==='b') rows=rows.filter(function(g){return g.log2FC<0;});
        if (gDe.geneFilter){ var q=gDe.geneFilter.toUpperCase(); rows=rows.filter(function(g){return g.symbol.toUpperCase().indexOf(q)>-1;}); }
        var key=gDe.sortKey, dir=gDe.sortDir;
        rows=rows.slice().sort(function(a,b){
            var va,vb;
            if (key==='name'){ va=a.symbol.toUpperCase(); vb=b.symbol.toUpperCase(); return va<vb?-dir:va>vb?dir:0; }
            if (key==='lfc'){ va=a.log2FC; vb=b.log2FC; }
            else if (key==='auc'){ va=a.auc; vb=b.auc; }
            else if (key==='padj'){ va=a.pAdj; vb=b.pAdj; }
            else if (key==='meanA'){ va=a.meanA; vb=b.meanA; }
            else if (key==='meanB'){ va=a.meanB; vb=b.meanB; }
            else if (key==='pctA'){ va=a.pctA; vb=b.pctA; }
            else { va=a.pctB; vb=b.pctB; }
            return (va-vb)*dir;
        });
        return rows;
    }

    function deRenderTable() {
        var rows=deFilteredSortedGenes();
        var tb=document.getElementById("tpDeTbody");
        var cnt=document.getElementById("tpDeGeneCount");
        if (cnt) cnt.textContent=rows.length+" genes";
        if (!tb) return;
        var h=[]; var cap=Math.min(rows.length, 400); // DOM cap per spec
        for (var i=0;i<cap;i++){
            var g=rows[i];
            var dirCol=g.log2FC>0 ? DE_A_COL : DE_B_COL;
            var sel=(g.symbol===gDe.selectedGene) ? " tpDeRowSel" : "";
            h.push("<tr class='tpDeTrow"+sel+"' data-sym='"+htmlEscape(g.symbol)+"'>");
            h.push("<td class='tpDeGene'><span class='tpDeDirDot' style='background:#"+dirCol+"'></span>"+htmlEscape(g.symbol)+"</td>");
            h.push("<td class='tpDeNum' style='color:"+(g.log2FC>0?'#a94c2c':'#3a4a8c')+"'>"+g.log2FC.toFixed(2)+"</td>");
            h.push("<td class='tpDeNum'>"+(g.auc!==undefined?g.auc.toFixed(2):'')+"</td>");
            h.push("<td class='tpDeNum'>"+deFmtP(g.pAdj)+"</td>");
            h.push("<td class='tpDeNum' style='color:#6b6f76'>"+(g.meanA!==undefined?g.meanA.toFixed(2):'')+"</td>");
            h.push("<td class='tpDeNum' style='color:#6b6f76'>"+(g.meanB!==undefined?g.meanB.toFixed(2):'')+"</td>");
            h.push("<td class='tpDeNum' style='color:#6b6f76'>"+Math.round(g.pctA*100)+"%</td>");
            h.push("<td class='tpDeNum' style='color:#6b6f76'>"+Math.round(g.pctB*100)+"%</td>");
            h.push("</tr>");
        }
        tb.innerHTML=h.join("");
        // attr, not data(): jQuery's data() turns a gene named "123" into a number
        $("#tpDeTbody tr").click(function(){ deSelectGene($(this).attr("data-sym")); });
    }

    function deFmtP(p){
        if (p>=0.001) return p.toFixed(3);
        var e=p.toExponential(1); return e.replace("e","e");
    }

    function deRenderVolcano() {
        var host=document.getElementById("tpDeVolcanoSvg"); if(!host) return;
        var res=gDe.results; var genes=res.genes;
        var maxAbs=0, maxNeg=0;
        for (var i=0;i<genes.length;i++){
            var a=Math.abs(genes[i].log2FC); if(a>maxAbs)maxAbs=a;
            var nl=-Math.log10(Math.max(genes[i].pAdj,1e-300)); if(nl>maxNeg)maxNeg=nl;
        }
        var xMax=Math.ceil(maxAbs*1.08*2)/2 || 1;
        var yMax=(maxNeg*1.08)||1;
        var bx0=34,bx1=360,by0=10,by1=238;
        function sx(v){ return bx0 + (v+xMax)/(2*xMax)*(bx1-bx0); }
        function sy(v){ return by1 - (v/yMax)*(by1-by0); }
        var lfcCut=res.lfcCut, pCut=-Math.log10(res.padjCut);
        var s=[];
        s.push("<svg viewBox='0 0 368 268' style='width:100%;height:auto' id='tpDeVolSvgEl'>");
        // axes
        s.push("<line x1='"+bx0+"' y1='"+by0+"' x2='"+bx0+"' y2='"+by1+"' stroke='#e2e0da'/>");
        s.push("<line x1='"+bx0+"' y1='"+by1+"' x2='"+bx1+"' y2='"+by1+"' stroke='#e2e0da'/>");
        // threshold guides
        s.push("<line x1='"+sx(0)+"' y1='"+by0+"' x2='"+sx(0)+"' y2='"+by1+"' stroke='#cfc9bd' stroke-dasharray='2 4'/>");
        s.push("<line x1='"+sx(lfcCut)+"' y1='"+by0+"' x2='"+sx(lfcCut)+"' y2='"+by1+"' stroke='#cfc9bd' stroke-dasharray='2 4'/>");
        s.push("<line x1='"+sx(-lfcCut)+"' y1='"+by0+"' x2='"+sx(-lfcCut)+"' y2='"+by1+"' stroke='#cfc9bd' stroke-dasharray='2 4'/>");
        s.push("<line x1='"+bx0+"' y1='"+sy(pCut)+"' x2='"+bx1+"' y2='"+sy(pCut)+"' stroke='#cfc9bd' stroke-dasharray='2 4'/>");
        // points
        var sig=deSignificant(genes, res); var sigSet={}; sig.forEach(function(g){sigSet[g.symbol]=1;});
        for (var p=0;p<genes.length;p++){
            var g=genes[p]; var nlg=-Math.log10(Math.max(g.pAdj,1e-300));
            var isSig=sigSet[g.symbol]; var isSel=(g.symbol===gDe.selectedGene);
            var col=isSel ? "#23262b" : (isSig ? "#"+(g.log2FC>0?DE_A_COL:DE_B_COL) : "#cfcec8");
            var op=isSel?1:(isSig?0.85:0.55); var rr=isSel?5:3;
            s.push("<circle class='tpDeVolPt' data-sym='"+htmlEscape(g.symbol)+"' cx='"+sx(g.log2FC).toFixed(1)+"' cy='"+sy(nlg).toFixed(1)+"' r='"+rr+"' fill='"+col+"' fill-opacity='"+op+"' style='cursor:pointer'/>");
        }
        // No labels by default — with long gene IDs they pile up unreadably.
        // Label only the gene the user has selected (clicked in the table or
        // volcano); its point is also drawn larger and in ink above.
        if (gDe.selectedGene) {
            for (var t=0;t<genes.length;t++){
                if (genes[t].symbol!==gDe.selectedGene) continue;
                var g2=genes[t], nlg2=-Math.log10(Math.max(g2.pAdj,1e-300));
                var anchor=g2.log2FC>0?"end":"start", dx=g2.log2FC>0?-7:7;
                s.push("<text x='"+(sx(g2.log2FC)+dx).toFixed(1)+"' y='"+(sy(nlg2)-7).toFixed(1)+"' font-size='11' font-weight='600' font-family='monospace' fill='#23262b' text-anchor='"+anchor+"'>"+htmlEscape(g2.symbol)+"</text>");
                break;
            }
        }
        // axis titles
        s.push("<text x='"+((bx0+bx1)/2)+"' y='262' font-size='9.5' fill='#8b8f96' text-anchor='middle'>log₂ fold change (A / B)</text>");
        s.push("<text x='10' y='"+((by0+by1)/2)+"' font-size='9.5' fill='#8b8f96' text-anchor='middle' transform='rotate(-90 10 "+((by0+by1)/2)+")'>−log₁₀ p-adj</text>");
        s.push("</svg>");
        host.innerHTML=s.join("");
        $("#tpDeVolcanoSvg .tpDeVolPt").click(function(){ deSelectGene($(this).attr("data-sym")); });
    }

    function deRenderPlot(){ if (gDe.plotType==='ma') deRenderMA(); else deRenderVolcano(); }

    function deRenderMA() {
        // MA plot: x = average expression (log2 of the mean of the two group means),
        // y = log2 fold-change. Uses meanA/meanB from the results.
        var host=document.getElementById("tpDeVolcanoSvg"); if(!host) return;
        var res=gDe.results; var genes=res.genes;
        function avgExpr(g){ return Math.log2(((g.meanA||0)+(g.meanB||0))/2 + 1); }
        var xMax=0, maxAbs=0, i;
        for (i=0;i<genes.length;i++){ var ax=avgExpr(genes[i]); if(ax>xMax)xMax=ax; var a=Math.abs(genes[i].log2FC); if(a>maxAbs)maxAbs=a; }
        xMax=xMax*1.05||1; var yMax=Math.ceil(maxAbs*1.08*2)/2||1;
        var bx0=34,bx1=360,by0=10,by1=238;
        function sx(v){ return bx0 + (v/xMax)*(bx1-bx0); }
        function sy(v){ return (by0+by1)/2 - (v/yMax)*((by1-by0)/2); }
        var lfcCut=res.lfcCut;
        var s=[];
        s.push("<svg viewBox='0 0 368 268' style='width:100%;height:auto'>");
        s.push("<line x1='"+bx0+"' y1='"+by0+"' x2='"+bx0+"' y2='"+by1+"' stroke='#e2e0da'/>");
        s.push("<line x1='"+bx0+"' y1='"+by1+"' x2='"+bx1+"' y2='"+by1+"' stroke='#e2e0da'/>");
        // guides at logFC 0 and ±lfcCut
        s.push("<line x1='"+bx0+"' y1='"+sy(0).toFixed(1)+"' x2='"+bx1+"' y2='"+sy(0).toFixed(1)+"' stroke='#bbb' stroke-dasharray='2 3'/>");
        s.push("<line x1='"+bx0+"' y1='"+sy(lfcCut).toFixed(1)+"' x2='"+bx1+"' y2='"+sy(lfcCut).toFixed(1)+"' stroke='#cfc9bd' stroke-dasharray='2 4'/>");
        s.push("<line x1='"+bx0+"' y1='"+sy(-lfcCut).toFixed(1)+"' x2='"+bx1+"' y2='"+sy(-lfcCut).toFixed(1)+"' stroke='#cfc9bd' stroke-dasharray='2 4'/>");
        var sig=deSignificant(genes, res); var sigSet={}; sig.forEach(function(g){sigSet[g.symbol]=1;});
        for (var p=0;p<genes.length;p++){
            var g=genes[p]; var isSig=sigSet[g.symbol]; var isSel=(g.symbol===gDe.selectedGene);
            var col=isSel ? "#23262b" : (isSig ? "#"+(g.log2FC>0?DE_A_COL:DE_B_COL) : "#cfcec8");
            var op=isSel?1:(isSig?0.85:0.5); var rr=isSel?5:3;
            s.push("<circle class='tpDeVolPt' data-sym='"+htmlEscape(g.symbol)+"' cx='"+sx(avgExpr(g)).toFixed(1)+"' cy='"+sy(g.log2FC).toFixed(1)+"' r='"+rr+"' fill='"+col+"' fill-opacity='"+op+"' style='cursor:pointer'/>");
        }
        if (gDe.selectedGene) {
            for (var t=0;t<genes.length;t++){ if (genes[t].symbol!==gDe.selectedGene) continue;
                var g2=genes[t];
                s.push("<text x='"+(sx(avgExpr(g2))-7).toFixed(1)+"' y='"+(sy(g2.log2FC)-7).toFixed(1)+"' font-size='11' font-weight='600' font-family='monospace' fill='#23262b' text-anchor='end'>"+htmlEscape(g2.symbol)+"</text>"); break; }
        }
        s.push("<text x='"+((bx0+bx1)/2)+"' y='262' font-size='9.5' fill='#8b8f96' text-anchor='middle'>average expression (log₂)</text>");
        s.push("<text x='10' y='"+((by0+by1)/2)+"' font-size='9.5' fill='#8b8f96' text-anchor='middle' transform='rotate(-90 10 "+((by0+by1)/2)+")'>log₂ fold change (A / B)</text>");
        s.push("</svg>");
        host.innerHTML=s.join("");
        $("#tpDeVolcanoSvg .tpDeVolPt").click(function(){ deSelectGene($(this).attr("data-sym")); });
    }

    // Per-gene A-vs-B expression distribution (violin). Uses the browser's real
    // per-cell expression vectors (the same ones used to color the map) split by
    // group membership — no backend needed.
    function deRenderViolin(sym) {
        var host=document.getElementById("tpDeViolin"); if(!host) return;
        if (!sym) { host.innerHTML="<div class='tpDeVolHint' style='padding:8px 2px'>Click a gene above to see its expression in Group A vs Group B.</div>"; return; }
        var mi=gDe.metaInfo;
        if (!mi || !mi.arr) { host.innerHTML="<div class='tpDeVolHint' style='padding:8px 2px'>(distribution unavailable)</div>"; return; }
        host.innerHTML="<div class='tpDeVolHint' style='padding:8px 2px'>Loading "+htmlEscape(sym)+"&hellip;</div>";
        var geneId=sym;
        if (db.geneSyns){ var ids=db.findGenesExact(sym); if (ids && ids.length) geneId=ids[0]; }
        db.loadExprAndDiscretize(geneId, function(exprArr){
            if (gDe.selectedGene!==sym) return; // selection changed while loading
            var arr=mi.arr, aset=new Set(gDe.a), bset=new Set(gDe.b);
            var aVals=[], bVals=[];
            for (var i=0;i<exprArr.length;i++){
                var t=arr[i], e=exprArr[i];
                if (aset.has(t)) aVals.push(e);
                else if (gDe.bMode==='rest') bVals.push(e);
                else if (bset.has(t)) bVals.push(e);
            }
            deDrawViolin(host, sym, aVals, bVals);
        }, null, "none");
    }

    function deViolinStats(vals) {
        /* density (histogram) + median/mean for one group's expression values */
        var n=vals.length, max=0, i;
        for (i=0;i<n;i++) if (vals[i]>max) max=vals[i];
        var s=vals.slice().sort(function(a,b){return a-b;});
        var median = n ? (n%2 ? s[(n-1)/2] : (s[n/2-1]+s[n/2])/2) : 0;
        var sum=0; for (i=0;i<n;i++) sum+=vals[i];
        return { n:n, max:max, median:median, mean:n?sum/n:0, sorted:s };
    }

    function dePctl(sorted, q){ if(!sorted.length) return 0; return sorted[Math.min(sorted.length-1, Math.floor(q*sorted.length))]; }

    function deDrawViolin(host, sym, aVals, bVals) {
        var W=368, H=170, bx0=40, bx1=356, by0=14, by1=140;
        var sa=deViolinStats(aVals), sb=deViolinStats(bVals);
        // cap the y-axis at the 98th percentile so a few high-expressing cells
        // don't flatten the whole distribution (matrices may be raw counts)
        var yMax=Math.max(dePctl(sa.sorted,0.98), dePctl(sb.sorted,0.98));
        if (yMax<=0) yMax=Math.max(sa.max, sb.max, 0.001);
        yMax*=1.05;
        var NB=26; // density bins
        function density(sorted){
            var d=new Array(NB).fill(0), n=sorted.length, j=0;
            for (var i=0;i<n;i++){ var bi=Math.min(NB-1, Math.floor(sorted[i]/yMax*NB)); d[bi]++; }
            // light 3-point smoothing; normalize to peak
            var sm=d.map(function(v,k){ var a=d[k-1]||0,b=d[k+1]||0; return (a+2*v+b)/4; });
            var pk=Math.max.apply(null, sm)||1;
            return sm.map(function(v){ return v/pk; });
        }
        function sy(v){ return by1 - (v/yMax)*(by1-by0); }
        function violin(cx, dens, col){
            var halfW=52, out=[];
            // right side down, left side up -> closed mirrored path
            for (var k=0;k<NB;k++){ var y=sy((k+0.5)/NB*yMax); out.push((k===0?"M":"L")+(cx+dens[k]*halfW).toFixed(1)+" "+y.toFixed(1)); }
            for (var k2=NB-1;k2>=0;k2--){ var y2=sy((k2+0.5)/NB*yMax); out.push("L"+(cx-dens[k2]*halfW).toFixed(1)+" "+y2.toFixed(1)); }
            out.push("Z");
            return "<path d='"+out.join(" ")+"' fill='#"+col+"' fill-opacity='0.35' stroke='#"+col+"' stroke-width='1'/>";
        }
        var s=[];
        s.push("<svg viewBox='0 0 "+W+" "+H+"' style='width:100%;height:auto'>");
        // y axis
        s.push("<line x1='"+bx0+"' y1='"+by0+"' x2='"+bx0+"' y2='"+by1+"' stroke='#e2e0da'/>");
        s.push("<line x1='"+bx0+"' y1='"+by1+"' x2='"+bx1+"' y2='"+by1+"' stroke='#e2e0da'/>");
        var ticks=[0, yMax/2, yMax];
        ticks.forEach(function(tv){ s.push("<text x='"+(bx0-4)+"' y='"+(sy(tv)+3).toFixed(1)+"' font-size='9' font-family='monospace' fill='#8b8f96' text-anchor='end'>"+tv.toFixed(1)+"</text>"); });
        var cxA=Math.round(bx0+(bx1-bx0)*0.32), cxB=Math.round(bx0+(bx1-bx0)*0.72);
        s.push(violin(cxA, density(sa.sorted), DE_A_COL));
        s.push(violin(cxB, density(sb.sorted), DE_B_COL));
        // median lines
        s.push("<line x1='"+(cxA-16)+"' y1='"+sy(sa.median).toFixed(1)+"' x2='"+(cxA+16)+"' y2='"+sy(sa.median).toFixed(1)+"' stroke='#23262b' stroke-width='1.5'/>");
        s.push("<line x1='"+(cxB-16)+"' y1='"+sy(sb.median).toFixed(1)+"' x2='"+(cxB+16)+"' y2='"+sy(sb.median).toFixed(1)+"' stroke='#23262b' stroke-width='1.5'/>");
        // x labels
        s.push("<text x='"+cxA+"' y='"+(by1+15)+"' font-size='11' font-weight='600' fill='#"+DE_A_COL+"' text-anchor='middle'>A</text>");
        s.push("<text x='"+cxB+"' y='"+(by1+15)+"' font-size='11' font-weight='600' fill='#"+DE_B_COL+"' text-anchor='middle'>B</text>");
        s.push("<text x='10' y='"+((by0+by1)/2)+"' font-size='9.5' fill='#8b8f96' text-anchor='middle' transform='rotate(-90 10 "+((by0+by1)/2)+")'>expression</text>");
        s.push("</svg>");
        // footer: gene + n + median
        s.push("<div style='font-size:11px;color:#6b6f76;font-family:monospace;padding:2px 2px 0'>"+
            htmlEscape(sym)+" &middot; A n="+deFmt(sa.n)+" med="+sa.median.toFixed(2)+" &middot; B n="+deFmt(sb.n)+" med="+sb.median.toFixed(2)+"</div>");
        host.innerHTML=s.join("");
    }

    function deDownloadCsv() {
        var res=gDe.results; if(!res) return;
        var rows=res.genes.slice().sort(function(a,b){return a.pAdj-b.pAdj;});
        var aName=res.aLabel, bName=res.bLabel, f=res.filters||{};
        // every text cell quoted, on one line, and never a formula (sheetText)
        function q(s){ return '"'+sheetText(s).replace(/"/g,'""')+'"'; }
        // header lines are comments: a line break in a label would start a row
        function oneLine(s){ return sheetText(s); }
        function sig(g){ return (Math.abs(g.log2FC)>=res.lfcCut && g.pAdj<res.padjCut
                                 && Math.max(g.pctA,g.pctB)>=res.minPct) ? 1 : 0; }
        var excl=[];
        if (f.exclude_mito) excl.push("mitochondrial");
        if (f.exclude_ribo) excl.push("ribosomal");
        if (f.exclude_hemo) excl.push("hemoglobin");
        // self-documenting header (commented) so a downloaded file states exactly
        // what it contains — same gene set the FDR is computed over
        var lines=[
            "# UCSC Cell Browser differential expression",
            "# dataset: "+oneLine(db.name||""),
            "# group A: "+oneLine(aName)+" (n="+deFmt(res.nA)+")",
            "# group B: "+oneLine(bName)+" (n="+deFmt(res.nB)+")",
            "# test: Wilcoxon rank-sum",
            "# gene filters (define the tested set = the FDR denominator = the rows below):",
            "#   detected in >= "+(f.min_gene_cells!=null?f.min_gene_cells:3)+" cells in a group",
            "#   detected in >= "+Math.round((f.min_pct!=null?f.min_pct:res.minPct||0)*100)+"% of a group",
            "#   excluded gene classes: "+(excl.length?excl.join(", "):"none"),
            "# p_adj: Benjamini-Hochberg FDR over the "+rows.length+" genes below",
            "# significant column: 1 = |log2FC| >= "+res.lfcCut+" and p_adj < "+res.padjCut
        ];
        if (res.cached) lines.push("# note: significant-gene subset of a saved comparison");
        lines.push("gene,log2FC,auc,p_adj,mean_A,mean_B,pct_A,pct_B,significant,group_A,group_B,test");
        for (var i=0;i<rows.length;i++){
            var g=rows[i];
            lines.push([q(g.symbol), g.log2FC, g.auc, g.pAdj, g.meanA, g.meanB, g.pctA, g.pctB, sig(g),
                q(aName), q(bName), q(res.test)].join(","));
        }
        var blob=new Blob([lines.join("\n")], {type:"text/csv"});
        var a=document.createElement("a"); a.href=URL.createObjectURL(blob);
        a.download="cellbrowser_DE_results.csv"; document.body.appendChild(a); a.click();
        setTimeout(function(){ URL.revokeObjectURL(a.href); a.remove(); }, 100);
    }

    // ---- empty state (§7) ----------------------------------------------

    function deEmptyStateHtml(res) {
        var canLoosen = deSignificant(res.genes, {lfcCut:0.25, padjCut:res.padjCut, minPct:res.minPct}).length>0;
        var h=[];
        h.push("<div class='tpDeEmpty'>");
        h.push("<h3>No genes passed the thresholds</h3>");
        h.push("<p>The rank-sum test found no gene with |log₂FC| ≥ "+htmlEscape(res.lfcCut)+" and adjusted p < "+htmlEscape(res.padjCut)+
               ". These two populations may be transcriptionally similar, or the groups may be too small to reach significance.</p>");
        h.push("<div class='tpDeEmptyBtns'>");
        if (canLoosen)
            h.push("<button class='tpDeLoosen' id='tpDeLoosen'>Loosen to |log₂FC| ≥ 0.25, p-adj < "+htmlEscape(res.padjCut)+"</button>");
        h.push("<button class='tpDeEditGroups' id='tpDeEditGroups'>Edit groups</button>");
        h.push("</div></div>");
        return h.join("");
    }

    function deLoosen() {
        // re-filter the EXISTING result in place (p-values unchanged) — no re-run
        gDe.results.lfcCut=0.25;
        gDe.lfcCut=0.25;
        deRenderResults();
        deRenderBody();
    }

    // ---- gene selection recolors scatter (§6) --------------------------

    function deSelectGene(sym) {
        if (!sym) return;
        // clicking the already-selected gene toggles the highlight off
        if (sym===gDe.selectedGene) { deClearGene(); return; }
        gDe.selectedGene=sym;
        $("#tpDeTbody tr").removeClass("tpDeRowSel");
        $("#tpDeTbody tr").filter(function(){ return this.getAttribute("data-sym")===sym; }).addClass("tpDeRowSel");
        deRenderPlot();       // highlight the point in the volcano/MA
        deRenderViolin(sym);  // show the gene's A-vs-B distribution in the pop-up
        // We deliberately do NOT recolor the map by the gene: the results pop-up
        // covers the canvas (so nobody sees it) and it would replace the grouping
        // legend needed to build the next comparison. The violin is the per-gene view.
    }

    function deClearGene(silent) {
        gDe.selectedGene=null;
        if (silent) return;
        $("#tpDeTbody tr").removeClass("tpDeRowSel");
        if (gDe.active && gDe.results) { deRenderPlot(); deRenderViolin(null); }
    }

    // only export these functions
    return {
        "main":main,
        "selectizeClear" : selectizeClear,
        "selectizeSetValue" : selectizeSetValue,
        "deOpen" : deOpen
    }

}();

function _tpReset() {
/* for debugging: reset the intro setting */
    localStorage.removeItem("introShown");
}
