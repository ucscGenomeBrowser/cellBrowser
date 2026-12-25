'use strict';
// maxPlot: a fast scatter plot class
/*jshint globalstrict: true*/
/*jshint -W069 */
/*jshint -W104 */
/*jshint -W117 */

// TODO:
// fix mouseout into body -> marquee stays

function getAttr(obj, attrName, def) {
    var val = obj[attrName];
    if (val===undefined)
        return def;
    else
        return val;
}

function cloneObj(d) {
/* returns a deep copy of an object, wasteful and destroys old references */
    // see http://stackoverflow.com/questions/122102/what-is-the-most-efficient-way-to-deep-clone-an-object-in-javascript
    return JSON.parse(JSON.stringify(d));
}

function isValid(x) {
    /* x is not null nor undefined */
    return (x!==null && x!==undefined)
}

function cloneArray(a) {
/* returns a copy of an array */
    return a.slice();
}

function copyObj(src, trg) {
/* object copying: copies all values from src to trg */
    var key;
    for (key in src) {
        trg[key] = src[key]; // copies each property to the objCopy object
  }
}

function debug(msg) {
    if (window.doDebug)
        console.log(msg);
}

class CellSelection {
    /* The set of selected cell indices, as one byte per cell. Same interface as the Set() that
     * was used before (size, has, add, delete, clear, forEach, values), but bulk operations on
     * millions of cells are simple array loops, and in WebGL mode .flags is uploaded as-is
     * as the a_Selected attribute. */
    constructor(n) {
        this.flags = new Uint8Array(n);
        this.size = 0;
    }

    resize(n) {
        /* keep the selection if the cell count is unchanged, otherwise start empty */
        if (n === this.flags.length)
            return;
        this.flags = new Uint8Array(n);
        this.size = 0;
    }

    has(i) {
        return this.flags[i] === 1;
    }

    add(i) {
        if (i < this.flags.length && this.flags[i] === 0) {
            this.flags[i] = 1;
            this.size++;
        }
        return this;
    }

    delete(i) {
        if (this.flags[i] === 1) {
            this.flags[i] = 0;
            this.size--;
            return true;
        }
        return false;
    }

    clear() {
        this.flags.fill(0);
        this.size = 0;
    }

    fill() {
        /* select all cells */
        this.flags.fill(1);
        this.size = this.flags.length;
    }

    recount() {
        /* recalculate size after the flags have been changed directly */
        const flags = this.flags;
        let n = 0;
        for (let i = 0; i < flags.length; i++)
            n += flags[i];
        this.size = n;
    }

    forEach(func) {
        const flags = this.flags;
        for (let i = 0; i < flags.length; i++)
            if (flags[i] === 1)
                func(i);
    }

    *values() {
        const flags = this.flags;
        for (let i = 0; i < flags.length; i++)
            if (flags[i] === 1)
                yield i;
    }

    toArray() {
        /* return the selected cell indices as an array of ints */
        const flags = this.flags;
        const arr = new Array(this.size);
        let j = 0;
        for (let i = 0; i < flags.length; i++)
            if (flags[i] === 1)
                arr[j++] = i;
        return arr;
    }
}

function triangulateOutlines(outlines) {
    /* turn a set of cell outlines, as loaded by cbData and summed up by addOutlineSet() in MaxPlot, into
     * triangles for WebGL: returns {tris, edges}, indexes into the outline points, three per triangle, two per
     * edge. Ear clipping, so concave cells (common in MERFISH) are filled correctly. Done once per set, the
     * result is kept on the set and shared by all panels. */
    if (outlines.tris)
        return outlines;
    const counts = outlines.counts;
    const starts = outlines.starts;
    const verts = outlines.verts;
    let pointCount = 0;
    for (let i = 0; i < counts.length; i++)
        if (counts[i] >= 3)
            pointCount += counts[i];
    const tris = new Uint32Array(3 * pointCount); // at most n-2 triangles per cell
    const edges = new Uint32Array(2 * pointCount);
    let t = 0;
    let e = 0;
    const idx = [];
    for (let c = 0; c < counts.length; c++) {
        const n = counts[c];
        if (n < 3)
            continue;
        const base = starts[c];
        const px = (j) => verts[2*(base+j)];
        const py = (j) => verts[2*(base+j)+1];
        for (let j = 0; j < n; j++) {
            edges[e++] = base + j;
            edges[e++] = base + (j+1) % n;
        }
        // orientation of the polygon, so convex corners can be told from concave ones
        let area = 0;
        for (let j = 0, l = n-1; j < n; l = j++)
            area += px(l)*py(j) - px(j)*py(l);
        const sign = area >= 0 ? 1 : -1;
        idx.length = 0;
        for (let j = 0; j < n; j++)
            idx.push(j);
        let guard = 0;
        while (idx.length > 3 && guard++ < 4*n) {
            let found = false;
            for (let k = 0; k < idx.length; k++) {
                const a = idx[(k + idx.length - 1) % idx.length], b = idx[k], d = idx[(k+1) % idx.length];
                const ax = px(a), ay = py(a), bx = px(b), by = py(b), dx = px(d), dy = py(d);
                const cross = (bx-ax)*(dy-ay) - (by-ay)*(dx-ax);
                if (cross*sign <= 0)
                    continue; // concave corner, not an ear
                // an ear: no other point inside the triangle a-b-d
                let inside = false;
                for (const m of idx) {
                    if (m===a || m===b || m===d)
                        continue;
                    const mx = px(m), my = py(m);
                    const c1 = ((bx-ax)*(my-ay) - (by-ay)*(mx-ax)) * sign;
                    const c2 = ((dx-bx)*(my-by) - (dy-by)*(mx-bx)) * sign;
                    const c3 = ((ax-dx)*(my-dy) - (ay-dy)*(mx-dx)) * sign;
                    if (c1 > 0 && c2 > 0 && c3 > 0) {
                        inside = true;
                        break;
                    }
                }
                if (inside)
                    continue;
                tris[t++] = base+a; tris[t++] = base+b; tris[t++] = base+d;
                idx.splice(k, 1);
                found = true;
                break;
            }
            if (!found)
                break; // self-intersecting outline: fill the rest as a fan below
        }
        for (let k = 1; k + 1 < idx.length; k++) {
            tris[t++] = base+idx[0]; tris[t++] = base+idx[k]; tris[t++] = base+idx[k+1];
        }
    }
    outlines.tris = tris.subarray(0, t);
    outlines.edges = edges.subarray(0, e);
    return outlines;
}

var gWebgl2Checked = false; // webgl2FailReason() has found that WebGL2 works, no need to check again

function webgl2FailReason() {
    /* return null if this browser can draw with WebGL2, otherwise a short reason why not.
     * The usual causes: WebGL switched off in the browser, a blocklisted GPU or driver,
     * hardware acceleration disabled, or a remote desktop / VM without a GPU.
     * Creating the test context is slow, so once it worked, it is not done again, e.g. for each
     * panel of a grid. A failure is checked again. */
    if (gWebgl2Checked)
        return null;
    if (!window.WebGL2RenderingContext)
        return "no-webgl2-support";
    try {
        const canv = document.createElement("canvas");
        const gl = canv.getContext("webgl2");
        if (!gl)
            return "no-webgl2-context";
        // free the test context right away, browsers allow only a few at a time
        const loseExt = gl.getExtension("WEBGL_lose_context");
        if (loseExt)
            loseExt.loseContext();
    } catch (err) {
        return "webgl2-error";
    }
    gWebgl2Checked = true;
    return null;
}

function MaxPlot(div, top, left, width, height, args) {
    // a class that draws circles onto a canvas, like a scatter plot
    // div is a div DOM element under which the canvas will be created
    // top, left: position in pixels, integers
    // width and height: integers, in pixels, includes the status line

    const HIDCOORD = 12345; // magic value for missing coordinates
      // In rare instances, coordinates are saved but should not be shown. This way of implementing hiding
      // may look hacky, but it simplifies the logic and improves performance.

    // export this special value so other part of the code can use it
    this.hiddenCoord = HIDCOORD;

    const DEBUG = false;
    const WEBGL_DEBUG = false;

    var self = this; // 'this' has two conflicting meanings in javascript.
    // I use 'self' to refer to object variables, so I can use 'this' to refer to the caller context

    const gTextSize = 16; // size of cluster labels
    const gTitleSize = 18; // size of title text
    const gStatusHeight = 14; // height of status bar
    const gSliderFromBottom = 66; // distance from bottom to top of slider div
    const gZoomButtonSize = 30; // size of zoom buttons
    const gZoomFromLeft = 10;  // position of zoom buttons from left
    const gZoomFromBottom = 140;  // position of zoom buttons from bottom
    const gButtonBackground = "rgba(230, 230, 230, 0.85)" // grey level of buttons
    const gButtonDarkBackground = "rgba(75, 75, 75, 0.85)";
    const gButtonBackgroundClicked = "rgba(180, 180, 180, 0.6)"; // grey of buttons when clicked
    const gButtonDarkBackgroundClicked = "rgba(50, 50, 50, 0.6)";
    const gButtonBackgrounds = [gButtonBackground, gButtonDarkBackground, gButtonBackgroundClicked, gButtonDarkBackgroundClicked];
    const gCloseButtonFromRight = 60; // distance of "close" button from right edge
    const gOutlineMinRadius = 1.5; // cell outlines are drawn instead of dots once a cell's radius is this many pixels
    const gOutlineEdgeRadius = 4; // and their edges once it is this many pixels, below that they make the picture dark
    const gOutlineMaxTiles = 64; // tiled outlines: draw dots if more tiles than this are in view, about 2000 cells each
    const gOutlineMaxCells2d = 10000; // canvas-2D only: draw dots if more cells than this are in view, about 5 us per outline
    const gOutlinesPerPath = 200; // cells per canvas path when drawing outlines, see drawOutlines()
    const gToolbarHeight = 36; // height of the bar above the panels in grid mode, see setToolbar()
    const gToolbarCloseFromRight = 30; // distance of the smaller close button from right edge in grid mode

    const nonFatColor = "F9F9F9"; // color used in fattening mode for all non-fat cells
    const nonFatColorRect = "DDDDDD"; // rectangle mode: color used in fattening mode for all non-fat cells
    const nonFatColorCircles = "BBBBBB"; // color used in fattening mode for all non-fat cell circles

    // Light mode
    const defaultLightMode = 1;
    if(args !== undefined && args !== null) {
        self.lightMode = getAttr(args, "lightMode", defaultLightMode);
    } else {
        self.lightMode = defaultLightMode;
    }

    // Setter for changes
    this.setLightMode = (mode) => {
        if(mode !== 1 && mode !== 2) {
            throw(`Error: Invalid light mode: ${mode}`);
        }

        // Set the new light mode
        this.lightMode = mode;

        // Adjust all interactable colors
        /** @type {HTMLCollection} */
        let toolDivButtons = this.toolDiv.children;
        for(let button of toolDivButtons) {
            switch(button.style.backgroundColor) {
                case gButtonBackground:
                    button.style.backgroundColor = gButtonDarkBackground;
                    break;
                case gButtonBackgroundClicked:
                    button.style.backgroundColor = gButtonDarkBackgroundClicked;
                    break;
                case gButtonDarkBackground:
                    button.style.backgroundColor = gButtonBackground;
                    break;
                case gButtonDarkBackgroundClicked:
                    button.style.backgroundColor = gButtonBackgroundClicked;
                    break;
                default:
            }

            let img = button.firstChild;
            if(this.isLight()) {
                img.style.filter = "";
            } else {
                img.style.filter = "invert(1)";
            }
        }

        /** @type {HTMLCollection} */
        let zoomDivButtons = this.zoomDiv.children;
        for(let button of zoomDivButtons) {
            if(gButtonBackgrounds.includes(button.style.backgroundColor)){
                button.style.backgroundColor = this.isLight() ? gButtonBackground : gButtonDarkBackground;
            }
        }
        $('#mpSliderReset').children()[0].style.fill = this.isLight() ? "black" : "white";
        $(self.alphaSlider).css('background', this.isLight() ? '' : 'rgba(120,120,120,0.6)');
        $(self.radiusSlider).css('background', this.isLight() ? '' : 'rgba(120,120,120,0.6)');

        if (self.sliderDiv) self.sliderDiv.style.backgroundColor = hasToolbar() ? "transparent" : (this.isLight() ? "rgba(255,255,255,0.75)" : "rgba(30,30,30,0.7)");
        if (hasToolbar()) self.group.bar.style.backgroundColor = self.isLight() ? "rgb(240, 240, 240)" : "rgb(25, 25, 25)";
        $(`#${this.div.id} > #tpWatermark`).css('color', this.isLight() ? 'black' : 'white');
        $('#mpProgressLabel').css('color', this.isLight() ? 'black' : 'white');

        // Adjust status line color
        this.statusLine.style.backgroundColor = self.isLight() ? "rgb(240, 240, 240)" : "rgb(25, 25, 25)";
        const borderColor = self.isLight() ? "#DDD" : "#333";
        this.statusLine.style["border-left"]=`1px solid ${borderColor}`;
        this.statusLine.style["border-right"]=`1px solid ${borderColor}`;
        this.statusLine.style["border-top"]=`1px solid ${borderColor}`;

        // Adjust the canvas' colors
        /** @type {HTMLCanvasElement} */
        const canvas = this.canvas;
        if(self.usesWebGL()) {
            if(canvas.style.backgroundColor !== "transparent") {
                // All webGL canvas should be transparent, so this should not be called
                canvas.style.backgroundColor = this.isLight() ? "black" : "white";
            }
        } else if(canvas.style.backgroundColor !== "transparent") {
            canvas.style.backgroundColor = this.isLight() ? "white" : "black";
        }

        if (self.group && self.group.active===self) {
            const _b = `3px solid ${this.isLight() ? "black" : "white"}`;
            this.activeBorderDiv.style.borderTop    = _b;
            this.activeBorderDiv.style.borderRight  = _b;
            this.activeBorderDiv.style.borderBottom = _b;
            this.activeBorderDiv.style.borderLeft   = _b;
            for (const other of self.otherPlots())
                other.setLightMode(mode);
        }

        self._labelCache = null; // label colors changed, invalidate bitmap cache

        this.drawDots();
    }

    // Drawing mode: 2 = WebGL2, 0 and 1 = canvas 2D
    const defaultDrawMode = 2;
    if(args !== undefined && args !== null) {
        self.mode = getAttr(args, "drawMode", defaultDrawMode);
    } else {
        self.mode = defaultDrawMode;
    }

    // called with an event name when the WebGL context is lost, restored, or cannot be restored
    self.onWebglEvent = null;

    // fall back to canvas 2D if this browser cannot do WebGL2. webglFailReason stays null otherwise.
    self.webglFailReason = null;
    if (self.mode === 2) {
        self.webglFailReason = webgl2FailReason();
        if (self.webglFailReason !== null) {
            console.warn("maxPlot: WebGL2 is not available ("+self.webglFailReason+"), drawing with canvas 2D");
            self.mode = 1;
        }
    }

    this.isLight = function() {return this.lightMode === 1;}

    // the rest of the initialization is done at the end of this file,
    // because the init involves many functions that are not defined yet here
    
    this.initCanvas = function (div, top, left, width, height, args) {
        /* initialize a new Canvas */

        div.style.top = top+"px";
        div.style.left = left+"px";
        div.style.position = "absolute";
        div.style.display = "block";
        self.div = div;

        self.gSampleDescription = "cell";

        let canvDiv = document.createElement('div');
        canvDiv.id = 'mpCanvases';
        canvDiv.style.position = "relative";
        canvDiv.style.display = "block";
        canvDiv.style.width = `${width}px`;
        canvDiv.style.height = `${height - gStatusHeight}px`;
        this.canvDiv = canvDiv;
        div.appendChild(canvDiv);

        if(self.usesWebGL()) [self.bgCtx, self.bgCanvas] = addCanvasToDiv(canvDiv, top, left, width, height-gStatusHeight, false, 'mpBackgroundCanvas', 1);
        [self.ctx, self.canvas] = addCanvasToDiv(canvDiv, top, left, width, height-gStatusHeight, self.usesWebGL(), 'mpCanvas', self.mode);
        if(self.usesWebGL()) [self.labelCtx, self.labelCanvas] = addCanvasToDiv(canvDiv, top, left, width, height-gStatusHeight, true, 'mpLabelCanvas', 1);

        // webgl2FailReason() checked a test canvas, but the real context or the shaders can still
        // fail (too many contexts, GPU reset, driver bugs). Then rebuild the plot with canvas 2D.
        if (self.usesWebGL()) {
            let failReason = null;
            if (!self.ctx)
                failReason = "webgl2-context-failed";
            else {
                let programOk = false;
                try {
                    programOk = self.initWebGLProgram();
                } catch (err) {
                    console.error("maxPlot: WebGL setup failed:", err);
                }
                if (!programOk)
                    failReason = "webgl2-shader-failed";
            }
            if (failReason!==null) {
                console.warn("maxPlot: "+failReason+", drawing with canvas 2D");
                self.webglFailReason = failReason;
                self.mode = 1;
                for (let canv of [self.bgCanvas, self.canvas, self.labelCanvas])
                    if (canv)
                        canv.remove();
                self.bgCtx = self.bgCanvas = self.labelCtx = self.labelCanvas = undefined;
                self.program = undefined;
                [self.ctx, self.canvas] = addCanvasToDiv(canvDiv, top, left, width, height-gStatusHeight, false, 'mpCanvas', self.mode);
            }
        }

        if (self.usesWebGL()) {
            // the browser can take the WebGL context away at any time: GPU driver reset or update,
            // GPU process crash, sleep/resume, a phone putting the tab into the background
            self.glContextLost = false;
            self.canvas.addEventListener("webglcontextlost", onWebglContextLost, false);
            self.canvas.addEventListener("webglcontextrestored", onWebglContextRestored, false);
        }

        /* Transparent overlay div used to show the active-screen border in
         * split screen mode. Sits above all canvases via z-index so the
         * border is never painted over. pointer-events:none so it doesn't
         * block mouse interaction. */
        var activeBorderDiv = document.createElement('div');
        activeBorderDiv.style.position    = "absolute";
        activeBorderDiv.style.top         = "0";
        activeBorderDiv.style.left        = "0";
        activeBorderDiv.style.width       = "100%";
        activeBorderDiv.style.height      = "100%";
        activeBorderDiv.style.boxSizing   = "border-box";
        activeBorderDiv.style.pointerEvents = "none";
        activeBorderDiv.style.zIndex      = "50";
        activeBorderDiv.style.border      = "none";
        canvDiv.appendChild(activeBorderDiv);
        self.activeBorderDiv = activeBorderDiv;

        self.interact = false;

        if (args && args.showClose===true) {
            self.closeButton = addChildControls(10, width-gCloseButtonFromRight);
        }

        if (args===undefined || (args["interact"]!==false)) {
            self.interact = true;

            addZoomButtons(height-gZoomFromBottom, gZoomFromLeft, self);
            addModeButtons(10, 10, self);
            addStatusLine(height-gStatusHeight, left, width, gStatusHeight);
            addTitleDiv(height-gTitleSize-gStatusHeight-4, 8);

            /* add the div used for the mouse selection/zoom rectangle to the DOM */
            var selectDiv = document.createElement('div');
            selectDiv.id = "mpSelectBox";
            selectDiv.style.border = "1px dotted black";
            selectDiv.style.position = "absolute";
            selectDiv.style.display  = "none";
            selectDiv.style.pointerEvents = "none";
            self.div.appendChild(selectDiv);

            var lassoCanvas = document.createElement('canvas');
            lassoCanvas.style.position = "absolute";
            lassoCanvas.style.top = "0px";
            lassoCanvas.style.left = "0px";
            lassoCanvas.style.width = width + "px";
            lassoCanvas.style.height = height + "px";
            lassoCanvas.style.pointerEvents = "none";
            lassoCanvas.style.display = "none";
            lassoCanvas.width = width;
            lassoCanvas.height = height;
            self.div.appendChild(lassoCanvas);
            self.lassoCanvas = lassoCanvas;
            self.lassoCtx = lassoCanvas.getContext("2d");

            // callbacks when user clicks or hovers over label or cell
            self.onLabelClick = null; // called on label click, args: text of label and event
            self.onCellClick = null; // called on cell click, args: array of cellIds and event
            self.onCellHover = null; // called on cell hover, arg: array of cellIds
            self.onNoCellHover = null; // called on hover over empty background
            self.onSelChange = null; // called when the selection has been changed, arg: array of cell Ids
            self.onLabelHover = null; // called when mouse hovers over a label
            self.onNoLabelHover = null; // called when mouse does not hover over a label
            self.onLineHover = null; // called when mouse over a trajectory line
            self.onRadiusAlphaChange = null; // called when user changes radius or alpha
            self.sliderTarget = null;        // if set, sliders control this renderer instead of self
            // self.onZoom100Click: called when user clicks the zoom100 button. Implemented below.
            self.selectBox = selectDiv; // we need this later
            self.setupMouse();

            // connected plots: all panels of a split screen or grid share one group object,
            // {plots: [...], active: plot, width, height}. plots[0] is the top-left panel, the
            // active panel has the zoom buttons and forwards zoom, mode and redraws to the others.
            // null when this plot is alone. See addPanel().
            self.group = null;

        }

        addProgressBars(top+Math.round(height*0.3), left+30);
        if (!args || args.showSliders===undefined || args.showSliders===true) {
            addSliders();
            if (self.sliderDiv) {
                self.sliderDiv.style.bottom = "";
                var sliderH = self.sliderDiv.offsetHeight || 38;
                self.sliderDiv.style.top = (height - gStatusHeight - sliderH - 4) + "px";
            }
        }

        //if (args && args.flipBook)
            self.addFlipbookSlider();

        // timer that is reset on every mouse move
        self.timer = null;
    }

    function isHidden(x, y, i) {
        /* special coords are used for circles that are off-screen or otherwise not visible */
        if (self.usesWebGL()) {
            // Check if current cell is hidden, if applicable
            if(i !== undefined) {
                /** @type {Uint8Array} */
                const hidden = self.coords.hidden;
                if(hidden[i] == 1) {
                    return true;
                }
            }

            /** @type {Matrix4} */
            const projection = self.port.projection;
            return (x < projection.left || x > projection.right || y < projection.bottom || y > projection.top);
        } else {
            return (x===HIDCOORD && y===HIDCOORD) // not shown (e.g. no coordinate or off-screen)
        }
    }

    function hexToGrey(hexColors) {
        let greyArray = []
        for (let i = 0; i < hexColors.length; i++) {
            // Extract red, green, and blue components
            let hexColor = hexColors[i];
            const red = parseInt(hexColor.slice(0, 2), 16);
            const green = parseInt(hexColor.slice(2, 4), 16);
            const blue = parseInt(hexColor.slice(4, 6), 16);

            // Calculate the grayscale value using the luminosity method
            const gray = Math.min(255, (self.isLight() ? 128 : 64) + Math.round(0.5 * (0.2126 * red + 0.7152 * green + 0.0722 * blue)));

            // Convert the grayscale value to a two-character hex string
            const grayHex = gray.toString(16).padStart(2, '0');

            // Return the grayscale hex color
            const greySixHex = `${grayHex}${grayHex}${grayHex}`;
            greyArray.push(greySixHex);
        }
        return greyArray;
    }

    this.getImageCanvas = function() {
        /* return a 2D canvas with the plot as it is shown, for saving as PNG.
         * In 2D mode, that is the drawing canvas itself. In WebGL mode the plot is three canvases on top
         * of each other: the background (image or plain color), the WebGL dots, whose colors are
         * inverted with a CSS filter (see addCanvasToDiv), and the labels. They are combined here. */
        if (!self.usesWebGL())
            return self.canvas;

        const width = self.canvas.width;
        const height = self.canvas.height;
        const out = document.createElement("canvas");
        out.width = width;
        out.height = height;
        const outCtx = out.getContext("2d");
        outCtx.drawImage(self.bgCanvas, 0, 0);

        // WebGL clears its buffer after showing a frame, so draw again and copy it in the same task
        self.drawDotsNow();
        const dots = document.createElement("canvas");
        dots.width = width;
        dots.height = height;
        const dotsCtx = dots.getContext("2d");
        dotsCtx.drawImage(self.canvas, 0, 0);
        // apply the CSS invert(1) by hand, ctx.filter is not supported by all browsers
        const img = dotsCtx.getImageData(0, 0, width, height);
        const px = img.data;
        for (let i = 0; i < px.length; i += 4) {
            px[i]   = 255 - px[i];
            px[i+1] = 255 - px[i+1];
            px[i+2] = 255 - px[i+2];
        }
        dotsCtx.putImageData(img, 0, 0);
        outCtx.drawImage(dots, 0, 0);

        outCtx.drawImage(self.labelCanvas, 0, 0);
        return out;
    };

    // ---- WebGL context loss and restore ----
    const GL_RESTORE_TIMEOUT_MS = 10000; // after this, tell the user to reload

    function webglEvent(eventName) {
        /* tell the page about a WebGL problem, e.g. so it can be counted */
        if (self.onWebglEvent)
            self.onWebglEvent(eventName);
    }

    function showGlMessage(text, withReload) {
        /* show a message over the plot, or remove it if text is null.
         * Keep a reference, not an id: the split view's canvases have the same ids. */
        let el = self.glMsgEl;
        if (text===null) {
            if (el)
                el.remove();
            self.glMsgEl = null;
            return;
        }
        if (!el) {
            el = document.createElement("div");
            self.glMsgEl = el;
            el.style.cssText = "position:absolute; top:40%; left:0; right:0; margin:auto; width:420px; z-index:60;"+
                "padding:12px; background:white; color:black; border:1px solid #888; text-align:center";
            self.canvDiv.appendChild(el);
        }
        el.textContent = text;
        if (withReload) {
            let btn = document.createElement("button");
            btn.textContent = "Reload the page";
            btn.style.marginTop = "8px";
            btn.style.display = "block";
            btn.style.marginLeft = "auto";
            btn.style.marginRight = "auto";
            btn.addEventListener("click", function() { location.reload(); });
            el.appendChild(btn);
        }
    }

    function onWebglContextLost(ev) {
        /* the GPU state is gone. preventDefault() asks the browser to restore the context later. */
        ev.preventDefault();
        self.glContextLost = true;
        console.warn("maxPlot: WebGL context lost, waiting for the browser to restore it");
        showGlMessage("The graphics card was reset. Restoring the plot...", false);
        webglEvent("webgl_context_lost");
        clearTimeout(self.glRestoreTimer);
        self.glRestoreTimer = setTimeout(function() {
            if (!self.glContextLost)
                return;
            showGlMessage("The graphics card was reset and the browser did not restore the plot.", true);
            webglEvent("webgl_restore_timeout");
        }, GL_RESTORE_TIMEOUT_MS);
    }

    function onWebglContextRestored(ev) {
        /* the browser gave us a new, empty context: rebuild everything on the GPU from the data kept in JS */
        clearTimeout(self.glRestoreTimer);
        if (self.restoreWebGL()) {
            showGlMessage(null);
            webglEvent("webgl_context_restored");
        } else {
            showGlMessage("The graphics card was reset and the plot could not be restored.", true);
            webglEvent("webgl_restore_failed");
        }
    }

    this.stopWebglWatch = function() {
        /* the plot is being removed: no more timeout message or events for it */
        clearTimeout(self.glRestoreTimer);
        self.onWebglEvent = null;
    };

    this.restoreWebGL = function() {
        /* re-create the WebGL program and upload all buffers again, then redraw. Returns false on failure. */
        let ok = false;
        try {
            ok = self.initWebGLProgram();
        } catch (err) {
            console.error("maxPlot: WebGL restore failed:", err);
        }
        if (!ok)
            return false;
        self.glContextLost = false;
        self.outlineGl = null; // made again on the next draw
        self.ctx.viewport(0, 0, self.canvas.width, self.canvas.height);
        if (self.coords.gl)
            self.bindBuffer(2, self.a_Position, self.coords.gl, self.ctx.FLOAT);
        self.bindColors();     // no-op if no colors are set yet
        self._bindSelected();  // no-op if no coords yet
        if (self.coords.hidden)
            self.bindBuffer(1, self.a_Hidden, self.coords.hidden, self.ctx.UNSIGNED_BYTE);
        if (self.coords.orig)
            self.drawDots();
        return true;
    };

    this.usesWebGL = function() {
        return !(self.mode === 0 || self.mode === 1)
    };

    this.initPort = function(args) {
        /* init all viewport related state (zoom, radius, alpha) */
        self.port = {};
        self.port.radius     = getAttr(args, "radius", null);    // current radius of the circles, 0=one pixel dots
        self.port.zoomRange = {}; // object with keys minX, , maxX, minY, maxY, in data units

        self.port.projection = new Matrix4();

        // we keep a copy of the 'initial' arguments at 100% zoom
        self.port.initZoom   = {};
        self.port.initRadius = self.port.radius;                      // circle radius at full zoom
        self.port.initAlpha   = getAttr(args, "alpha", 0.3);
    };

    this.initPlot = function(args) {
        /* create a new scatter plot on the canvas */
        if (args===undefined)
            args = {};

        self.scalingDone = false;
        self.axes = null; // see setAxes()

        self.globalOpts = args;

        // everything related to circle coordinates
        self.coords = {};
        self.coords.orig = null;   // coordinates of cells in original coordinates
        self.coords.labels    = null;   // cluster label positions in pixels, array of [x,y,text]
        self.plotLabels    = null;   // per-plot label coords (not shared between split plots)
        self.plotPxLabels  = null;   // per-plot scaled pixel label coords
        self.plotLabelBbox = null;   // per-plot label bounding boxes

        self.coords.px   = null;   // coordinates of cells and labels as screen pixels or (HIDCOORD,HIDCOORD) if not shown
        self.coords.gl   = null;   // coordinates of cells in WebGL space
        self.coords.hidden = null; // Hidden coordinates (used by WebGL drawing)
        self.coords.labelBbox = null;   // cluster label bounding boxes, array of [x1,x2,x2,y2]

        self.col = {};
        self.col.pal = null;        // list of six-digit hex codes
        self.col.arr = null;        // length is coords.px/2, one byte per cell = index into self.col.pal

        self.selCells = new CellSelection(0);  // selected cells (drawn in black), sized in setCoords

        self.fatIdx = null;        // Index of value that is in "fat mode" (=cells bigger, all other cells in light-grey)
        self.hoverLabelIdx = null; // index of the cluster label under the mouse, drawn bigger

        self.doDrawLabels = true;  // should cluster labels be drawn?
        self.initPort(args);

        // mouse drag mode: can be "select", "move", "zoom" or "lasso"
        self.dragMode = "select";
        self.lassoPath = [];

        // for zooming and panning
        self.mouseDownX = null;
        self.mouseDownY = null;
        self.panCopy    = null;

        // to detect if user just clicked on a dot
        self.dotClickX = null;
        self.dotClickY = null;

        // the background image for spatial mode
        self.background = null;

        // label bitmap cache: { key → {canvas, textWidth} }; null = needs rebuild
        self._labelCache = null;

        self.activateMode(getAttr(args, "mode", "move"));
        // the WebGL program was already set up above, right after creating the canvases
    };

    this.initWebGLProgram = function() {
        // Fetch the rendering context for quick reference and typing
        /** @type {WebGL2RenderingContext} */
        const ctx = self.ctx;

        // Set the canvas' clear color
        ctx.clearColor(0, 0, 0, 0);

        // Enable blending and set blend equation
        // Derived equation in CMY space: A_Src * Col_Src + (1 - A_Src) * A_Dst * Col_Dst
        ctx.enable(ctx.BLEND);
        ctx.blendFuncSeparate(ctx.SRC_ALPHA, ctx.ONE_MINUS_SRC_ALPHA, ctx.ONE, ctx.ONE);

        // Crate the GLSL shaders from the external source code
        // Vertex shader GLSL code
        const VERTEX_SHADER_SRC = `
        precision mediump float;
        attribute vec2 a_Position;
        attribute vec3 a_Color;
        attribute float a_ColID;
        attribute float a_Selected;
        attribute float a_Hidden;

        uniform float u_Radius;
        uniform mat4 u_Projection;
        uniform float u_Layer;
        uniform float u_LightMode;

        uniform float u_FatID;
        uniform float u_AnySelected;

        varying vec4 v_Position;
        varying vec3 v_Color;

        void main() {
            // Compute layer per-vertex in shader (replaces JS bindLayers loop):
            //   2  = selected cell
            //   1  = fat (highlighted) cell
            //  -1  = color index 0 (background/unassigned)
            //   0  = normal cell
            float l_Layer;
            if(a_Selected == 1.0) {
                l_Layer = 2.0;
            } else if(u_FatID >= 0.0 && a_ColID == u_FatID) {
                l_Layer = 1.0;
            } else if(a_ColID == 0.0) {
                l_Layer = -1.0;
            } else {
                l_Layer = 0.0;
            }

            float l_Depth;
            if(u_Layer != l_Layer || a_Hidden == 1.0) {
                l_Depth = -2.0;
            } else if(u_Layer == 2.0) {
                l_Depth = 0.9;
            } else if(u_Layer == 1.0) {
                l_Depth = 0.8;
            } else {
                l_Depth = 0.0;
            }

            v_Position = vec4(a_Position, -l_Depth, 1.0) * u_Projection;
            gl_Position = v_Position;
            gl_PointSize = u_Radius * 2.0;

            if((u_FatID == -1.0 && u_AnySelected == 0.0) || !(u_Layer == 0.0 || u_Layer == -1.0)) {
                v_Color = a_Color;
            } else if(l_Layer == -1.0) {
                // color index 0 (e.g. expression 0): fixed grey like the 2D path's greyImgIdx (#b2b2b2).
                // The luminosity formula below would turn light colors like magma's 0-bin almost white.
                v_Color = vec3(0.698, 0.698, 0.698);
            } else {
                float l_Red = 0.08 + a_Color[0];
                float l_Green = 0.08 + a_Color[1];
                float l_Blue = 0.08 + a_Color[2];
                float l_Luminosity = ((0.2126 * l_Red + 0.7152 * l_Green + 0.0722 * l_Blue) * 0.5) + (u_LightMode == 1.0 ? 0.5 : 0.25);
                v_Color = vec3(l_Luminosity, l_Luminosity, l_Luminosity);
            }
        }
        `;
        // Fragemnt shader GLSL code
        const FRAGMENT_SHADER_SRC = `
        precision mediump float;

        uniform float u_Alpha;
        uniform float u_Radius;

        uniform float u_CanvWidth;
        uniform float u_CanvHeight;
        uniform float u_Layer;
        uniform float u_LightMode;

        varying vec4 v_Position;
        varying vec3 v_Color;

        void main() {
            // Find the pixel coordinate of the vertex
            vec2 l_VpxCoord = vec2((v_Position.x + 1.0) / 2.0 * u_CanvWidth, (v_Position.y + 1.0) / 2.0 * u_CanvHeight);

            // Standardize and simplify the fragment coordinate
            vec2 l_FragCoord = vec2(gl_FragCoord.x - 0.5, gl_FragCoord.y - 0.5);

            // Find the distance between the fragment and the vertex
            float l_Dist = distance(l_FragCoord, l_VpxCoord);

            // Discard fragments outside the radius to form a circle
            if(l_Dist > u_Radius) {
                discard;
            } else if(u_Layer == 2.0 && l_Dist > u_Radius - 2.0) {
                if(u_LightMode == 1.0) {
                    // Light mode. Outline is black
                    gl_FragColor = vec4(1.0, 1.0, 1.0, 0.7);
                } else {
                    // Dark mode. Outline is white
                    gl_FragColor = vec4(0.0, 0.0, 0.0, 0.7);
                }
            } else {
                float l_Alpha = (u_Layer == 0.0 || u_Layer == -1.0) ? u_Alpha : 0.7;
                gl_FragColor = vec4(vec3(1.0, 1.0, 1.0) - v_Color, l_Alpha);
            }
        }
        `;
        const loadShader = (src, type) => {
            // Figure out if this is the vertex or fragment shader
            const shaderType = type === self.ctx.VERTEX_SHADER ? `vertex` : `fragment`

            // Create the shader
            const shader = self.ctx.createShader(type);
            if (!shader) {
                console.error(`Unable to create ${shaderType} shader`);
                return null;
            }

            // Set the program
            self.ctx.shaderSource(shader, src);

            // Compile the program
            self.ctx.compileShader(shader);
            if (!self.ctx.getShaderParameter(shader, self.ctx.COMPILE_STATUS)) {
                console.error(`Failed to compile ${shaderType} shader. Error: ${self.ctx.getShaderInfoLog(shader)}`);
                return null;
            }

            // Return the shader
            return shader;
        }
        const vertexShader = loadShader(VERTEX_SHADER_SRC, ctx.VERTEX_SHADER);
        const fragmentShader = loadShader(FRAGMENT_SHADER_SRC, ctx.FRAGMENT_SHADER);
        if (!vertexShader || !fragmentShader)
            return false;

        // Create the GLSL program
        self.program = ctx.createProgram();
        if (!self.program) {
            console.error("Error: Unable to create program");
            return false;
        }
        ctx.attachShader(self.program, vertexShader);
        ctx.attachShader(self.program, fragmentShader);
        ctx.linkProgram(self.program);
        if (!ctx.getProgramParameter(self.program, ctx.LINK_STATUS)) {
            console.error(`Failed to link shaders. Error: ${ctx.getProgramInfoLog(self.program)}`);
            return false;
        }
        ctx.useProgram(self.program);

        // Create local references for GLSL variables and set initial values
        /**
         * Gets the location of the specified GLSL attribute
         * 
         * @param {String} name Attribue name
         * @returns Attribute location
         */
        const getAttribute = (name) => {
            // Find attribute
            let attribute = ctx.getAttribLocation(self.program, name);
            if (attribute < 0) {
            throw (`Failed to get storage location of ${name}`);
            }

            // Enable assignment to the attribute
            ctx.enableVertexAttribArray(attribute);

            // Return attribute for later usage
            return attribute;
        }

        /**
         * Gets the location of the specified GLSL uniform
         * 
         * @param {String} name Uniform name
         * @returns Uniform location
         */
        const getUniform = (name) => {
            // Find attribute
            let uniform = ctx.getUniformLocation(self.program, name);
            if (!uniform) {
            throw (`Failed to get storage location of ${name}`);
            }

            // Return for later use
            return uniform;
        }

        // Get attributes
        self.a_Position = getAttribute('a_Position');
        self.a_Color    = getAttribute('a_Color');
        self.a_ColID    = getAttribute('a_ColID');
        self.a_Selected = getAttribute('a_Selected');
        self.a_Hidden   = getAttribute('a_Hidden');

        // Get uniforms
        self.u_Radius = getUniform('u_Radius');
        self.u_Projection = getUniform('u_Projection');
        self.u_FatID = getUniform('u_FatID');
        self.u_Layer = getUniform('u_Layer');
        self.u_AnySelected = getUniform('u_AnySelected');

        self.u_Alpha = getUniform('u_Alpha');
        self.u_CanvWidth = getUniform('u_CanvWidth');
        self.u_CanvHeight = getUniform('u_CanvHeight');
        self.u_LightMode = getUniform('u_LightMode');
        return true;
    }

    this.clear = function() {
        if(self.usesWebGL()) clearCanvas(this.bgCtx, this.bgCanvas.width, this.bgCanvas.height, false);
        clearCanvas(self.ctx, self.canvas.width, self.canvas.height, self.usesWebGL());
        if(self.usesWebGL()) clearCanvas(this.labelCtx, this.labelCanvas.width, this.labelCanvas.height, true);
    };

    this.setTitle = function (text) {
        self.title = text;
        self.titleDiv.innerHTML = text;
    };

    this.activateSliders = function () {
        $(self.alphaSlider).slider({
            "value": 4,
            "min"  : 1,
            "max"  : 7,
            "step" : 1,
            "slide": onChangeAlpha
        });
        $(self.radiusSlider).slider({
            "value": 4,
            "min"  : 1,
            "max"  : 7,
            "step" : 1,
            "slide": onChangeRadius
        });
        if (!self.isLight()) {
            $(self.alphaSlider).css('background', 'rgba(120,120,120,0.6)');
            $(self.radiusSlider).css('background', 'rgba(120,120,120,0.6)');
        }
    }

    this.setWatermark = function (text) {
        if (text==="" && self.watermark) {
            self.watermark.parentNode.removeChild(self.watermark);
            self.watermark = undefined;
            return;
        }

        if (self.watermark)
            self.watermark.parentNode.removeChild(self.watermark);

        var elem = document.createElement('div');
        elem.id = "tpWatermark";
        elem.style.cssText = `pointer-events: none;position: absolute; width: 1000px; opacity: 0.8; top: 10px; left: 45px; text-align: left; vertical-align: top; color: ${this.isLight() ? 'black' : 'white'}; font-size: 20px; font-weight:bold; font-style:oblique`;
        if (hasToolbar()) {
            // grid mode: the buttons are not on the panel, so the title can start at the left. Small panels
            // get a smaller title, cut at the close button.
            elem.style.left = "8px";
            elem.style.top = "6px";
            elem.style.fontSize = "15px";
            elem.style.width = `calc(100% - ${gToolbarCloseFromRight+16}px)`;
            elem.style.whiteSpace = "nowrap";
            elem.style.overflow = "hidden";
            elem.style.textOverflow = "ellipsis";
        }
        elem.textContent = text;
        self.div.appendChild(elem);
        self.watermark = elem;
    }

    // -- (private) helper functions
    // -- these are normal functions, not methods, they do not access "self"

    function gebi(idStr) {
        return document.getElementById(idStr);
    }

    function removeElById(idStr) {
        var el = gebi(idStr);
        if (el!==null) {
            el.parentNode.removeChild(el);
        }
    }

    function activateTooltip(selector) {
        /* uses bootstrap tooltip. Use noconflict in html, I had to rename BS's tooltip to avoid overwrite by jquery
         */
        if (window.jQuery && $.fn.bsTooltip!==undefined) {
            var ttOpt = {"html": true, "animation": false, "delay":{"show":400, "hide":100}, container:"body"};
            $(selector).bsTooltip(ttOpt);
        }
    }

    function guessRadius(coordCount) {
        /* a few rules to find a good initial radius, depending on the number of dots */
        if (coordCount > 50000)
            return 0;
        else if (coordCount > 10000)
            return 2;
        else if (coordCount > 4000)
            return 4;
        else
            return 5;
    }

    function createSliderSpan(id, width, height, left) {
        /* create div with given width and height */
        var div = document.createElement('span');
        div.id = id;
        div.style.position = "relative";
        div.style.width = width+"px";
        div.style.height = height+"px";
        div.style.left = left+"px";
        return div;
    }

    function createButton(width, height, id, title, text, imgFname, paddingTop, paddingBottom, addSep, addThickSep, fontSize) {
        /* make a light-grey div that behaves like a button, with text and/or an image on it
         * Images are hard to vertically center, so padding top can be specified.
         * */
        var div = document.createElement('div');
        div.id = id;
        div.className = "mpButton";
        div.style.backgroundColor = self.isLight() ? gButtonBackground : gButtonDarkBackground;
        div.style.width = width+"px";
        div.style.height = height+"px";
        div.style["z-index"]="10";
        div.style["text-align"]="center";
        div.style["vertical-align"]="middle";
        div.style["line-height"]=height+"px";
        if (fontSize === undefined || fontSize=== null) {
            if (text!==null)
                if (text.length>3)
                    div.style["font-size"]="11px";
                else
                    div.style["font-size"]="14px";
        } else {
            div.style["font-size"]=fontSize+"px";
        }
        div.style["font-weight"]="bold";
        div.style["font-family"]="sans-serif";

        if (title!==null)
            div.title = title;
        if (text!==null)
            div.innerHTML = text;
        if (imgFname!==null && imgFname!==undefined) {
            var img = document.createElement('img');
            img.src = imgFname;
            if (paddingTop!==null && paddingTop!==undefined) {
                img.style.paddingTop = paddingTop+"px";
            if (paddingBottom)
                img.style.paddingBottom = paddingBottom+"px";
            }

            if(!self.isLight()) {
                img.style.filter = "invert(1)";
            }

            div.appendChild(img);
        }
        if (addSep===true)
            div.style["border-bottom"] = "1px solid #D7D7D7";
        if (addThickSep===true)
            div.style["border-bottom"] = "2px solid #C7C7C7";


        // make color dark grey when mouse is pressed
        div.addEventListener("mousedown", function() {
                this.style.backgroundColor = self.isLight() ? gButtonBackgroundClicked : gButtonDarkBackgroundClicked;
        });

        div.addEventListener("mouseup", function() {
                this.style.backgroundColor = self.isLight() ? gButtonBackground : gButtonDarkBackground;
        });
        return div;
    }

    function makeCtrlContainer(top, left) {
        /* make a container for half-transprent ctrl buttons over the canvas */
        var ctrlDiv = document.createElement('div');
        ctrlDiv.id = "mpCtrls";
        ctrlDiv.style.position = "absolute";
        ctrlDiv.style.left = left+"px";
        ctrlDiv.style.top = top+"px";
        ctrlDiv.style["border-radius"]="2px";
        ctrlDiv.style["cursor"]="pointer";
        ctrlDiv.style["box-shadow"]="0px 2px 4px rgba(0,0,0,0.3)";
        ctrlDiv.style["border-top-left-radius"]="2px";
        ctrlDiv.style["border-top-right-radius"]="2px";
        ctrlDiv.style["user-select"]="none";
        return ctrlDiv;
    }

    function addZoomButtons(top, left, self) {
        /* add the plus/minus buttons to the DOM and place at position x,y on the screen */
        var width = gZoomButtonSize;
        var height = gZoomButtonSize;

        var plusDiv = createButton(width, height, "mpCtrlZoomPlus", "Zoom in. Keyboard: +", "+", null, null, null, true);
        //plusDiv.style["border-bottom"] = "1px solid #D7D7D7";

        var fullDiv = createButton(width, height, "mpCtrlZoom100", "Zoom in. Keyboard: space", "100%", null, null, null, true);
        //full.style["border-bottom"] = "1px solid #D7D7D7";

        var minusDiv = createButton(width, height, "mpCtrlZoomMinus", "Zoom out. Keyboard: -", "-");

        var ctrlDiv = makeCtrlContainer(top, left);
        ctrlDiv.appendChild(plusDiv);
        ctrlDiv.appendChild(fullDiv);
        ctrlDiv.appendChild(minusDiv);
        self.zoomDiv = ctrlDiv;

        self.div.appendChild(ctrlDiv);

        minusDiv.addEventListener('click', function() { self.zoomBy(0.75); self.drawDots(); });
        fullDiv.addEventListener('click', function() { self.zoom100(); self.drawDots()});
        plusDiv.addEventListener('click', function() { self.zoomBy(1.333); self.drawDots(); });
    }

    function addTitleDiv(top, left) {
        var div = document.createElement('div');
        div.className = "tpTitle";
        div.style.top = top+"px";
        div.style.left = left+"px";
        div.style.fontSize = gTitleSize;
        div.id = 'mpTitle';
        self.div.appendChild(div);
        self.titleDiv = div;
    }

    function onChangeAlpha(ev, ui) {
        if(DEBUG) console.log("alpha: "+ui.value);
        var sliderVal = ui.value; // 1-7
        var multMap = {
            7 : 0.10,
            6 : 0.3,
            5 : 0.7,
            4 : 1.0,
            3 : 1.2,
            2 : 1.5,
            1 : 2.0
        }
        var target = self.sliderTarget || self;
        target.port.alphaMult = multMap[sliderVal];
        if(DEBUG) console.log("alphaMult: "+target.port.alphaMult);
        target.calcRadius();
        target.drawDots();
        for (const other of target.otherPlots()) {
            if (target.coords !== other.coords)
                continue;
            other.port.alphaMult = multMap[sliderVal];
            other.calcRadius();
            other.drawDots();
        }
    }

    function onChangeRadius(ev, ui) {
        //if(DEBUG) console.log("radius: "+ui.value);
        var sliderVal = ui.value; // 1-7
        var multMap = {
            1 : 1/3,
            2 : 1/2,
            3 : 1/1.5,
            4 : 1.0,
            5 : 1.5,
            6 : 2.5,
            7 : 5.0
        }
        var target = self.sliderTarget || self;
        target.port.radiusMult = multMap[sliderVal];
        target.calcRadius();
        target.drawDots();
        for (const other of target.otherPlots()) {
            if (target.coords !== other.coords)
                continue;
            other.port.radiusMult = multMap[sliderVal];
            other.calcRadius();
            other.drawDots();
        }
    }

    function addSliders() {
        /* add sliders for transparency and radius */
        // alpha reset slider: a label, a slider + a reset button
        var sliderWidth = 90;
        //var fromLeft = canvWidth - sliderWidth - 2*45 - 50;

        var alphaSlider = createSliderSpan("mpAlphaSlider", sliderWidth, 10, 35);
        self.alphaSlider = alphaSlider; // see activateSliders() for the jquery UI part of the code, executed later
        alphaSlider.style.float = "left";
        //alphaSlider.style.top = "3px";

        // container for label + control elements
        var alphaCont = document.createElement('div');
        alphaCont.id = "mpAlphaCont";
        //alphaCont.style.left = "150px"; // cellbrowser.css defines grid widths: 45
        alphaCont.className = "sliderContainer";
        alphaCont.style.top = "23px";
        alphaCont.style.left = "5px";

        var alphaLabel = document.createElement('div'); // contains the slider and the reset button, floats right
        alphaLabel.id = "alphaSliderLabel";
        alphaLabel.textContent = "Transparency";
        alphaLabel.className = "sliderLabel";

        // reset button
        var undoSvg = '<svg xmlns="http://www.w3.org/2000/svg" height="1em" viewBox="0 0 512 512"><!--! Font Awesome Free 6.4.2 by @fontawesome - https://fontawesome.com License - https://fontawesome.com/license (Commercial License) Copyright 2023 Fonticons, Inc. --><path d="M212.333 224.333H12c-6.627 0-12-5.373-12-12V12C0 5.373 5.373 0 12 0h48c6.627 0 12 5.373 12 12v78.112C117.773 39.279 184.26 7.47 258.175 8.007c136.906.994 246.448 111.623 246.157 248.532C504.041 393.258 393.12 504 256.333 504c-64.089 0-122.496-24.313-166.51-64.215-5.099-4.622-5.334-12.554-.467-17.42l33.967-33.967c4.474-4.474 11.662-4.717 16.401-.525C170.76 415.336 211.58 432 256.333 432c97.268 0 176-78.716 176-176 0-97.267-78.716-176-176-176-58.496 0-110.28 28.476-142.274 72.333h98.274c6.627 0 12 5.373 12 12v48c0 6.627-5.373 12-12 12z"/></svg>';

        //var alphaReset = createButton(15, 15, "mpAlphaReset", "Reset transparency", undoSvg, null, null, null, false, false, 10);
        //alphaReset.style.float = "right";
        //alphaReset.style.marginLeft = "2px";
        //alphaReset.addEventListener ('click',  function() { self.resetAlpha(); self.drawDots();}, false);

        var sliderReset = createButton(15, 15, "mpSliderReset", "Reset transparency and circle size", undoSvg, null, null, null, false, false, 10);
        sliderReset.style.backgroundColor = "transparent";
        sliderReset.style.float = "right";
        sliderReset.firstChild.style.fill = self.isLight() ? "black" : "white";
        //sliderReset.style.lineHeight = "16px";
        sliderReset.style.marginLeft = "10px";
        sliderReset.style.top = "0px";
        sliderReset.style.top = "0px";
        sliderReset.style.position = "relative";
        sliderReset["z-index"] = "10"; // ? why ?
        sliderReset.addEventListener ('click',  function() { self.resetAlpha(); self.resetRadius(); self.drawDots()}, false);

        alphaCont.appendChild(alphaLabel);
        alphaCont.appendChild(alphaSlider);
        //alphaCont.appendChild(alphaReset);
        alphaCont.appendChild(sliderReset);

        // Radius reset slider: label, slider and reset button
        var radiusSlider = createSliderSpan("mpRadiusSlider", sliderWidth, 10, 35);
        radiusSlider.style.float = "left";
        self.radiusSlider = radiusSlider; // see activateSliders() for the jquery UI part of the code, executed later

        // container for label + slider and reset button

        var radiusCont = document.createElement('span');
        radiusCont.className = "sliderContainer";
        radiusCont.id = "mpRadiusDiv";
        radiusCont.style.left = "5px";
        radiusCont.style.top = "5px";
        radiusCont.appendChild(radiusSlider)


        var radiusLabel = document.createElement('span'); // contains the slider and the reset button, floats right
        radiusLabel.id = "radiusSliderLabel";
        radiusLabel.textContent = "Circle Size";
        radiusLabel.style.width = "110px";
        radiusLabel.className = "sliderLabel";

        radiusCont.appendChild(radiusLabel);
        radiusCont.appendChild(radiusSlider);
        //radiusCont.appendChild(sliderReset);
        var brEl = document.createElement('br');
        radiusCont.appendChild(brEl);

        // add both to the big container div that holds all three slider elements
        var sliderDiv = document.createElement('div');
        sliderDiv.style.bottom = "42px";
        sliderDiv.style.right = "5px";
        sliderDiv.style.width = "200px";
        sliderDiv.style.height = "41px";
        sliderDiv.style.position = "absolute";
        sliderDiv.style.zIndex = "10";
        sliderDiv.style.borderRadius = "4px";
        sliderDiv.style.backgroundColor = self.isLight() ? "rgba(255,255,255,0.75)" : "rgba(30,30,30,0.7)";
        sliderDiv.id = "mpSliderDiv";
        sliderDiv.appendChild(radiusCont);
        sliderDiv.appendChild(alphaCont);
        self.div.appendChild(sliderDiv);
        self.sliderDiv = sliderDiv; // for quickResize()
    }

    var _flipbookRafId = null;
    var _flipbookPendingIdx = null;
    var _flipbookPendingEv = null;

    function onChangeFlipBook(ev) {
        _flipbookPendingIdx = $( self.flipBookEl ).slider( "value" );
        _flipbookPendingEv = ev;
        if (_flipbookRafId !== null) return; // already scheduled for this frame
        _flipbookRafId = requestAnimationFrame(function() {
            _flipbookRafId = null;
            var idx = _flipbookPendingIdx;
            var pendEv = _flipbookPendingEv;

            self.selectClear(true);
            self.selectByColor(idx);

            var mouseEv = pendEv.originalEvent.originalEvent;
            if (self.onSliderChange)
                self.onSliderChange(idx, mouseEv.clientX, mouseEv.clientY);

            self.drawDots();
        });
    }

    function addCloseButton(top, left) {
        /* add close button and sync checkbox */
        var div = document.createElement('div');
        div.style.cursor = "default";
        div.style.left = left+"px";
        div.style.top = top+"px";
        div.style.display = "block";
        div.style.position = "absolute";
        div.style.fontSize = gTitleSize;
        div.style.padding = "3px";
        div.style.borderRadius = "3px";
        div.style.border = "1px solid #c5c5c5";
        div.style.backgroundColor = "#f6f6f6";
        div.style.color = "#454545";
        div.id = 'mpCloseButton';
        div.textContent = "Close";
        self.div.appendChild(div);
        return div;
    }

    function addChildControls(top, left) {
        return addCloseButton(top, left);
    }

    function appendButton(parentDiv, id, title, imgName) {
        /* add a div styled like a button under div */
        var div = document.createElement('div');
        div.title = title;
        div.id = id;

    }

    function addModeButtons(top, left, self) {
        /* add the zoom/move/select control buttons to the DOM */
        var ctrlDiv = makeCtrlContainer(top, left);

        var bSize = gZoomButtonSize;
        
        var moveButton = createButton(bSize, bSize, "mpIconModeMove", "Move mode. Keyboard: Alt or m", null, "img/move.png", 4, 4, true);
        moveButton.addEventListener('click', function() { self.activateMode("move");}, false);

        var selectButton = createButton(bSize, bSize, "mpIconModeSelect", "Select mode. Keyboard: shift or s", null, "img/select.png", 0, 4, true);
        selectButton.addEventListener ('click',  function() { self.activateMode("select")}, false);

        var zoomButton = createButton(bSize, bSize, "mpIconModeZoom", "Zoom-to-rectangle mode. Keyboard: Windows/Command or z", null, "img/zoom.png", 4, 4);
        zoomButton.addEventListener ('click', function() { self.activateMode("zoom")}, false);

        var lassoButton = createButton(bSize, bSize, "mpIconModeLasso",
            "Lasso select mode: draw a freehand shape to select cells. Shift+draw to add regions to selection.",
            null, "img/lasso.png", 0, 4, true);
        lassoButton.addEventListener('click', function() { self.activateMode("lasso"); }, false);

        var clusterSelectButton = createButton(bSize, bSize, "mpIconModeClusterSelect",
            "Cluster select mode: click a cell or label to select all cells in its cluster. Shift+click to add clusters to selection.",
            null, "img/marker.png", 0, 4, true);
        clusterSelectButton.addEventListener('click', function() {
            self.activateMode("clusterSelect");
        }, false);

        self.icons = {};
        self.icons["move"] = moveButton;
        self.icons["select"] = selectButton;
        self.icons["lasso"] = lassoButton;
        self.icons["clusterSelect"] = clusterSelectButton;
        self.icons["zoom"] = zoomButton;

        //ctrlDiv.innerHTML = htmls.join("");
        ctrlDiv.appendChild(moveButton);
        ctrlDiv.appendChild(selectButton);
        ctrlDiv.appendChild(lassoButton);
        ctrlDiv.appendChild(clusterSelectButton);
        ctrlDiv.appendChild(zoomButton);

        self.div.appendChild(ctrlDiv);
        self.toolDiv = ctrlDiv;

        activateTooltip('.mpIconButton');
    }

    function setStatus(text) {
        var extra = self.statusLine.querySelector('#tpCellCount');
        self.statusLine.innerHTML = text;
        if (extra) self.statusLine.appendChild(extra);
    }

    function addStatusLine(top, left, width, height) {
        /* add a status line div */
        var div = document.createElement('div');
        div.id = "mpStatus";
        div.style.backgroundColor = self.isLight() ? "rgb(240, 240, 240)" : "rgb(25, 25, 25)";
        div.style.position = "absolute";
        div.style.top = top+"px";
        //div.style.left = left+"px";
        div.style.width = width+"px";
        div.style.height = height+"px";
        
        const borderColor = self.isLight() ? "#DDD" : "#333";
        div.style["border-left"]=`1px solid ${borderColor}`;
        div.style["border-right"]=`1px solid ${borderColor}`;
        div.style["border-top"]=`1px solid ${borderColor}`;
        div.style["font-size"]=(gStatusHeight-1)+"px";
        div.style["cursor"]="pointer";
        div.style["font-family"] = "sans-serif";
        self.div.appendChild(div);
        self.statusLine = div;
    }

    function addProgressBars(top, left) {
       /* add the progress bar DIVs to the DOM */
       var div = document.createElement('div');
       div.id = "mpProgressBars";
       div.style.top = top+"px";
       div.style.left = left+"px";
       div.style.position = "absolute";

       var htmls = [];
       for (var i=0; i<3; i++) {
           htmls.push('<div id="mpProgressDiv'+i+'" style="display:none; height:17px; width:300px; background-color: rgba(180, 180, 180, 0.3)" style="">');
           htmls.push('<div id="mpProgress'+i+'" style="background-color:#666; height:17px; width:10%"></div>');
           htmls.push('<div id="mpProgressLabel'+i+`" style="color:${self.isLight() ? "black" : "white"}; line-height:17px; position:absolute; top:'+(i*17)+'px;left:100px">Loading...</div>`);
           htmls.push('</div>');
       }

       div.innerHTML = htmls.join("");
       self.div.appendChild(div);
    }

    function addCanvasToDiv(div, top, left, width, height, transparent = false, id = 'mpCanvas', drawMode = self.mode) {
        /* add a canvas element to the body element of the current page and keep left/top/width/eight in self */
        /** @type {HTMLCanvasElement} */
        var canv = document.createElement('canvas');
        canv.id = id;
        //canv.style.border = "1px solid #AAAAAA";
        canv.style.backgroundColor = transparent ? "transparent" : drawMode === 2
                                                                 ? self.isLight() ? "black" : "white"
                                                                 : self.isLight() ? "white" : "black";
        canv.style.position = "absolute";
        canv.style.display = "block";
        canv.style.width = width+"px";
        canv.style.height = height+"px";
        //canv.style.top = top+"px";
        //canv.style.left = left+"px";
        // No scaling = one unit on screen is one pixel. Essential for speed.
        canv.width = width;
        canv.height = height;
        
        // To simulate subtractive blending, we invert the colors on WebGL canvases, then pass in inverted (CMY) colors
        if(drawMode == 2) {
            canv.style.filter = "invert(1)";
        }

        // need to keep these as ints, need them all the time
        self.width = width;
        self.height = height;
        self.top = top; // location of the canvas in pixels
        self.left = left;

        div.appendChild(canv); // adds the canvas to the div element

        // Save the drawing context
        // Mode 0 and 1: CanvasRenderingContext2D
        // Mode 2: WebGLRenderingContext
        let ctx;
        switch(drawMode){
            case 0:
            case 1:
                // alpha:false recommended by https://developer.mozilla.org/en-US/docs/Web/API/Canvas_API/Tutorial/Optimizing_canvas
                // willReadFrequently:true avoids Chrome warnings when getImageData is used in drawPixels
                ctx = canv.getContext("2d", { alpha: transparent, willReadFrequently: true });
                break;
            case 2:
                // Find the canvas' webgl2 context
                ctx = canv.getContext("webgl2");

                if(!ctx) {
                    console.error("WebGL 2 not supported");
                    return [null, canv]; // initCanvas removes the canvas and falls back to 2D
                }
                break;
            default:
                console.error(`Error: Mode ${self.mode} not supported`);
                break;
        }

        // by default, the canvas background is transparent+black
        // we use alpha=false, so we need to initialize the canvas with white pixels
        clearCanvas(ctx, width, height, transparent);

        return [ctx, canv];
    }

    function scaleLabels(labels, zoomRange, borderSize, winWidth, winHeight) {
        /* scale cluster label position to pixel coordinates */
        if (labels===undefined)
            return undefined;

        winWidth = winWidth-(2*borderSize);
        winHeight = winHeight-(2*borderSize);

        var minX = zoomRange.minX;
        var maxX = zoomRange.maxX;
        var minY = zoomRange.minY;
        var maxY = zoomRange.maxY;

        var spanX = maxX - minX;
        var spanY = maxY - minY;
        var xMult = winWidth / spanX;
        var yMult = winHeight / spanY;

        // scale the label coords
        var pxLabels = [];
        for (var i = 0; i < labels.length; i++) {
            var annot = labels[i];
            var x = annot[0];
            var y = annot[1];
            var text = annot[2];
            // XX ignore anything outside of current zoom range. Performance?
            if ((isHidden(x,y) && !self.usesWebGL()) || (x < minX) || (x > maxX) || (y < minY) || (y > maxY)) {
                pxLabels.push(null);
            }
            else {
                var xPx = Math.round((x-minX)*xMult)+borderSize;
                var yPx = winHeight - Math.round((y-minY)*yMult)+borderSize;
                pxLabels.push([xPx, yPx, text]);
            }
        }
        return pxLabels;
    }

    function constrainVal(x, min, max) {
        /* if x is not in range min, max, limit to min or max */
        if (x < min)
            return min;
        if (x > max)
            return max;
        return x;
    }

    function scaleLines(lines, zoomRange, winWidth, winHeight) {
        /* scale an array of (x1, y1, x2, y2), cutting lines at the screen edges */
        var minX = zoomRange.minX;
        var maxX = zoomRange.maxX;
        var minY = zoomRange.minY;
        var maxY = zoomRange.maxY;

        var spanX = maxX - minX;
        var spanY = maxY - minY;
        var xMult = winWidth / spanX;
        var yMult = winHeight / spanY;

        // transform from data floats to screen pixel coordinates
        var pxLines = [];
        for (var lineIdx = 0; lineIdx < lines.length; lineIdx++) {
            var line = lines[lineIdx];
            var x1 = line[0];
            var y1 = line[1];
            var x2 = line[2];
            var y2 = line[3];

            var startInvis = ((x1 < minX) || (x1 > maxX) || (y1 < minY) || (y1 > maxY));
            var endInvis = ((x2 < minX) || (x2 > maxX) || (y2 < minY) || (y2 > maxY));

            // line is entirely hidden
            if (startInvis && endInvis)
                continue;

            if (startInvis) {
                x1 = constrainVal(x1, minX, maxX);
                y1 = constrainVal(y1, minY, maxY);
            }
            if (endInvis) {
                x2 = constrainVal(x2, minX, maxX);
                y2 = constrainVal(y2, minY, maxY);
            }

            var x1Px = Math.round((x1-minX)*xMult);
            var y1Px = winHeight - Math.round((y1-minY)*yMult);
            var x2Px = Math.round((x2-minX)*xMult);
            var y2Px = winHeight - Math.round((y2-minY)*yMult);
            pxLines.push( [x1Px, y1Px, x2Px, y2Px] );
        }
        return pxLines;
    }

    /**
     * 
     * @param {Array} coords 
     * @param {*} borderSize 
     * @param {*} zoomRange 
     * @param {*} winWidth 
     * @param {*} winHeight 
     * @param {*} annots 
     * @param {*} aspectRatio 
     * @returns 
     */
    function scaleCoords(coords, borderSize, zoomRange, winWidth, winHeight, annots, keepAspectRatio) {
    /* scale list of [x (float),y (float)] to integer pixels on screen.
     * Canvas origin is top-left, but usually plotting origin is bottom-left,
     * so also flip the Y axis. sets invisible coords to HIDCOORD.
     * When keepAspectRatio is true, uses equal pixels-per-data-unit on both
     * axes (centering the data) so tissue shapes are not distorted.
     * */
        if (coords===null)
            return;
        if(DEBUG) console.time("scale");
        var minX = zoomRange.minX;
        var maxX = zoomRange.maxX;
        var minY = zoomRange.minY;
        var maxY = zoomRange.maxY;

        var spanX = maxX - minX;
        var spanY = maxY - minY;

        winWidth = winWidth-(2*borderSize);
        winHeight = winHeight-(2*borderSize);

        var xMult, yMult, xOffset = 0, yOffset = 0;
        if (keepAspectRatio) {
            const mult = Math.min(winWidth / spanX, winHeight / spanY);
            xMult = mult;
            yMult = mult;
            xOffset = Math.round((winWidth  - spanX * mult) / 2);
            yOffset = Math.round((winHeight - spanY * mult) / 2);
        } else {
            xMult = winWidth / spanX;
            yMult = winHeight / spanY;
        }

        // keep the transform, the cell outlines are drawn with it, see dataToPx()
        self.port.pxTransform = {minX, minY, xMult, yMult, xOffset, yOffset, border: borderSize, height: winHeight};

        // transform from data floats to screen pixel coordinates
        var pixelCoords = new Uint16Array(coords.length);
        for (var i = 0; i < coords.length/2; i++) {
            var x = coords[i*2];
            var y = coords[i*2+1];
            // set everything outside of current zoom range to hidden, and cells without a coordinate,
            // which can be inside of the zoom range, e.g. in spatial layouts
            if ((x < minX) || (x > maxX) || (y < minY) || (y > maxY) || (x===HIDCOORD && y===HIDCOORD)) {
                pixelCoords[2*i] = HIDCOORD; // see isHidden()
                pixelCoords[2*i+1] = HIDCOORD;
            }
            else {
                var xPx = Math.round((x-minX)*xMult) + borderSize + xOffset;
                // our y-axis is flipped compared to matplotlib/R, so we do winHeight - pixel value
                // to make sure that our plot looks like the figures in the papers
                var yPx = winHeight - yOffset - Math.round((y-minY)*yMult) + borderSize;
                pixelCoords[2*i] = xPx;
                pixelCoords[2*i+1] = yPx;
            }
        }

        if(DEBUG) console.timeEnd("scale");
        return pixelCoords;
    }

    /**
     * Scale a list of coords to fit to the range [-1, 1], allowing them to be seen
     * at the default zoom and position for a webGL draw
     * 
     * @param {num[]} coords
     * 
     * @return Float32Array of [x, y] such that x and y fall into range [-1, 1]
     */
    function scaleCoordsWebGL(coords) {
        // Safety check
        if (coords === undefined || coords.length < 2 || coords.length % 2 != 0) return;

        // Special case: if there's only 1 point, set it to [0, 0]
        if(coords.length == 2) return new Float32Array([0, 0]);

        if(DEBUG) console.time("scale");

        // Find the coord range
        const zoomRange = self.port.zoomRange;
        let minX, minY, maxX, maxY;
        if(zoomRange) {
            [minX, minY, maxX, maxY] = [zoomRange.minX, zoomRange.minY, zoomRange.maxX, zoomRange.maxY];
        } else {
            // Backup: if zoomRange isn't defined, use the extreme values of the dataset
            for (let i = 0; i < coords.length / 2; i++) {
                const x = coords[i*2];
                const y = coords[i*2 + 1];

                if(minX === undefined || minX > x) minX = x;
                if(minY === undefined || minY > y) minY = y;
                if(maxX === undefined || maxX < x) maxX = x;
                if(maxY === undefined || maxY < y) maxY = y;
            }
        }

        // Find the span of x and y
        const spanX = maxX - minX;
        const spanY = maxY - minY;

        // Scale coordinates to fit [-1, 1] (accounting for the radius)
        const margin = self.port.radius;
        const canvas = self.canvas;
        let scaledCoords = new Float32Array(coords.length);
        if (self.coords && self.coords.keepAspectRatio) {
            // Use equal pixels-per-data-unit on both axes so shapes aren't distorted
            const ppu = Math.min((canvas.width - 2*margin) / spanX, (canvas.height - 2*margin) / spanY);
            const centerX = (minX + maxX) / 2;
            const centerY = (minY + maxY) / 2;
            // the data range that ends up at clip space -1..1, needed to place the background image and labels
            const halfX = canvas.width / 2 / ppu;
            const halfY = canvas.height / 2 / ppu;
            self.coords.glRange = {minX: centerX-halfX, maxX: centerX+halfX, minY: centerY-halfY, maxY: centerY+halfY};
            for(let i = 0; i < coords.length / 2; i++) {
                scaledCoords[2*i]   = (coords[i*2]   - centerX) * ppu / (canvas.width  / 2);
                scaledCoords[2*i+1] = (coords[i*2+1] - centerY) * ppu / (canvas.height / 2);
            }
        } else {
            const trueHalfSpanX = 1 - ((2 * margin) / canvas.width);
            const trueHalfSpanY = 1 - ((2 * margin) / canvas.height);
            const halfX = spanX / 2 / trueHalfSpanX;
            const halfY = spanY / 2 / trueHalfSpanY;
            if (self.coords)
                self.coords.glRange = {minX: minX+spanX/2-halfX, maxX: minX+spanX/2+halfX, minY: minY+spanY/2-halfY, maxY: minY+spanY/2+halfY};
            for(let i = 0; i < coords.length / 2; i++) {
                const x = coords[i*2];
                const y = coords[i*2 + 1];
                scaledCoords[2*i]   = ((x - minX) / (spanX / 2) - 1) * trueHalfSpanX;
                scaledCoords[2*i+1] = ((y - minY) / (spanY / 2) - 1) * trueHalfSpanY;
            }
        }

        if(DEBUG) console.timeEnd("scale");
        return scaledCoords;
    }

    function drawRect(ctx, pxCoords, coordColors, colors, radius, alpha, selCells, fatIdx) {
        /* draw not circles but tiny rectangles. Maybe good enough for 2pixels sizes */
       debug("Drawing "+coordColors.length+" rectangles, with fillRect");
       ctx.save();
       ctx.globalAlpha = alpha;
       var dblSize = 2*radius;
       var count = 0;

       if (selCells.size!==0 || fatIdx!==null)
           //colors = makeAllGreyHex(colors.length);
           colors = hexToGrey(colors);

       var fatCells = [];

       // first draw all the cells with value 0. Poor mans approximation of a z index. 
       // (Should be faster than sorting by z and drawing afterwards.)
       for (var i = 0; i < pxCoords.length/2; i++) {
           var pxX = pxCoords[2*i];
           var pxY = pxCoords[2*i+1];
           if (isHidden(pxX, pxY))
               continue;

           var valIdx = coordColors[i];
           // only plot color 0 (or -12345 (=NaN))
           if (valIdx!==0)
               continue;

           var col = colors[valIdx];
           if (fatIdx!==null) {
               if (valIdx===fatIdx) {
                   // fattened cells must be overdrawn later, so just save their coords now
                   fatCells.push(pxX);
                   fatCells.push(pxY);
                   continue
               }
           }
           ctx.fillStyle="#"+col;
           ctx.fillRect(pxX-radius, pxY-radius, dblSize, dblSize);
           count++;
       }

       // then draw all the cells with value <> 0. 
       for (var i = 0; i < pxCoords.length/2; i++) {
           var pxX = pxCoords[2*i];
           var pxY = pxCoords[2*i+1];
           if (isHidden(pxX, pxY))
               continue;

           var valIdx = coordColors[i];
           // only plot color != 0
           if (valIdx===0)
               continue;

           var col = colors[valIdx];
           if (fatIdx!==null) {
               if (valIdx===fatIdx) {
                   // fattened cells must be overdrawn later, so just save their coords now
                   fatCells.push(pxX);
                   fatCells.push(pxY);
                   continue
               }
               //else
                   //col = "DDDDDD";
                   //col = nonFatColorRect;
           }

           ctx.fillStyle="#"+col;
           ctx.fillRect(pxX-radius, pxY-radius, dblSize, dblSize);
           count++;
       }

       // overdraw the selection as black rectangles on top, at 2x radius so they stand out
       //if (fatIdx===null) {
           ctx.globalAlpha = 0.7;
           ctx.fillStyle= self.isLight() ? "black" : "white";
           var selRadius = radius * 2, selDblSize = selRadius * 2;
            selCells.forEach(function(cellId) {
               let pxX = pxCoords[2*cellId];
               let pxY = pxCoords[2*cellId+1];
               ctx.fillRect(pxX-selRadius, pxY-selRadius, selDblSize, selDblSize);
               count += 1;
            })
       //}
       // overdraw the fattened cells as blue rectangles on top
       if (fatCells.length!==0) {
           ctx.globalAlpha = 0.7;
           ctx.fillStyle="blue";
           for (var i = 0; i < fatCells.length/2; i++) {
               var pxX = fatCells[2*i];
               var pxY = fatCells[2*i+1];
               ctx.fillRect(pxX-radius, pxY-radius, dblSize, dblSize);
               count++;
           }
       }
       debug(count+" rectangles drawn (including selection+fattening)");
       ctx.restore();
       return count;
    }

    function drawCirclesStupid(ctx, pxCoords, coordColors, colors, radius, alpha, selCells, fatIdx) {
    /* TOO SLOW - Only used in testing/for demos. Not used anywhere else. Draw circles onto canvas with very slow functions.. */
       debug("Drawing "+coordColors.length+" circles with stupid renderer");
       ctx.globalAlpha = alpha;
       var dblSize = 2*radius;
       var count = 0;
       for (var i = 0; i < pxCoords.length/2; i++) {
           var pxX = pxCoords[2*i];
           var pxY = pxCoords[2*i+1];
           if (isHidden(pxX, pxY))
               continue;
           var valIdx = coordColors[i];
           var col = colors[valIdx];
           if (fatIdx!==null && valIdx!==fatIdx)
               col = nonFatColor;

           ctx.fillStyle="#"+col;
           ctx.beginPath();
           ctx.arc(pxX, pxY, radius, 0, 2 * Math.PI);
           ctx.closePath();
           ctx.fill();
           count++;
       }
       return count;
    }

    function intersectRect(r1left, r1right, r1top, r1bottom, r2left, r2right, r2top, r2bottom) {
      /* return true if two rectangles overlap,
       https://stackoverflow.com/questions/2752349/fast-rectangle-to-rectangle-intersection
	*/
      return !(r2left > r1right || r2right < r1left || r2top > r1bottom || r2bottom < r1top);
    }

    function drawLines(ctx, pxLines, width, height, attrs) {
        /* draw lines defined by array with (x1, y1, x2, y2) arrays.
         * color is a CSS name, so usually prefixed by # if a hexcode
         * width is the width in pixels.
         * */

        ctx.save();
        //ctx.globalAlpha = 1.0;

        ctx.strokeStyle = attrs.lineColor || "#888888";
        ctx.lineWidth = attrs.lineWidth || 3;
        ctx.globalAlpha = attrs.lineAlpha || 0.5;
        //ctx.miterLimit =2;
        //ctx.strokeStyle = "rgba(200, 200, 200, 0.3)";

        for (var i=0; i < pxLines.length; i++) {
            var line = pxLines[i];
            var x1 = line[0];
            var y1 = line[1];
            var x2 = line[2];
            var y2 = line[3];

            ctx.beginPath();
            ctx.moveTo(x1, y1);
            ctx.lineTo(x2, y2);
            ctx.stroke();
        }
        ctx.restore();
    }

    function drawLabelsSvg(svgLines, labelCoords, winWidth, winHeight, zoomFact) {
        /* given an array of [x, y, text], draw the text. returns bounding
         * boxes as array of [x1, y1, x2, y2]  */

        if (labelCoords===undefined)
            return undefined;

        for (var i=0; i < labelCoords.length; i++) {
            var coord = labelCoords[i];
            if (coord===null) { // outside of view range, push a null to avoid messing up the order of bboxArr
                continue;
            }

            var x = coord[0];
            var y = coord[1];
            var text = coord[2];

            // don't draw labels where the midpoint is off-screen
            if (x<0 || y<0 || x>winWidth || y>winHeight) {
                continue;
            }

            svgLines.push("<text font-family='sans-serif' font-size='"+(gTextSize+2)+"' fill='black' text-anchor='middle' x='"+x+"' y='"+y+"'>"+text+"</text>");
        }

    }

    self.drawLegendSvg = function (legend) {
        /* draw a legend onto the SVG given a legend object. */
        var legWidth = self.svgLabelWidth;
        var svgLines = self.svgLines;

        var rows = legend.rows;

        var legTitle = legend.title;
        var subTitle = legend.subTitle;

        var left = self.canvas.width; // x position where legend starts

        var lineHeight = gTextSize;

        var x = left + 11;
        var y = lineHeight;
        svgLines.push("<text font-family='sans-serif' font-size='"+gTextSize+"' fill='black' x='"+x+"' y='"+y+"'>"+legTitle+"</text>");
        y += lineHeight;

        if (subTitle) {
            svgLines.push("<text font-family='sans-serif' font-size='"+gTextSize+"' fill='black' text-anchor='middle' x='"+x+"' y='"+y+"'>"+subTitle+"</text>");
            y += lineHeight;
        }

        y += lineHeight;

        // get the sum of all rows, to calculate frequency
        // this code was copied from buildLegend -> refactor one day
        var sum = 0;
        for (var i = 0; i < rows.length; i++) {
            let count = rows[i].count;
            sum += count;
        }

        for (i = 0; i < rows.length; i++) {
            // a lot was copied from cellBrowser:buildLegend(), could use some refactoring to reduce duplication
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

            // this was copied from cellbrowser:buildLegend - refactor soon
            label = label.replace(/_/g, " ").replace(/'/g, "&#39;").trim();
            if (label==="") {
                label = "(empty)";
            }
            label = label.replace("&ndash;", "-");

            // draw colored rectangle first

            var textSize = gTextSize-3;

            svgLines.push("<rect width='15' height='15' fill='#"+colorHex+"' x='"+x+"' y='"+y+"'></rect>");

            var prec = 1;
            if (freq<1)
                prec = 2;

            //var lineCount = 0;
            //svgLines.push("<text font-family='sans-serif' font-size='"+textSize+"' fill='black' text-anchor='start' x='"+(x+18)+"' y='"+((y-4)+lineCount*textSize)+"'>"+label+"</text>");
            svgLines.push("<text font-family='sans-serif' font-size='"+textSize+"' fill='black' text-anchor='start' x='"+(x+18)+"' y='"+(y+8)+"'>"+label+"</text>");
            //}
            svgLines.push("<text font-family='sans-serif' font-size='"+textSize+"' fill='black' text-anchor='end' x='"+(left+legWidth-3)+"' y='"+(y+15)+"'>"+freq.toFixed(prec)+"%</text>");
            y+= textSize;

        }
        // cannot draw violin plots in SVG - no library for it
    };

    function spreadLabels(ctx, labelCoords, winHeight) {
        /* move overlapping labels apart vertically, so labels with close midpoints stay readable.
         * labelCoords is an array of [x, y, text] or null, as made by scaleLabels(), changed in place. */
        if (!labelCoords)
            return;
        const gap = 2; // min. pixels between two labels
        const boxes = [];
        ctx.save();
        ctx.font = "bold "+gTextSize+"px Sans-serif";
        for (const coord of labelCoords)
            if (coord!==null)
                boxes.push({coord: coord, halfW: ctx.measureText(coord[2]).width/2});
        ctx.restore();
        // the pairwise check gets slow with many labels, and so many labels overlap anyway
        if (boxes.length < 2 || boxes.length > 300)
            return;

        // labels only move vertically, so sort them by x once and only compare labels close enough in x
        boxes.sort((a, b) => a.coord[0] - b.coord[0]);
        const maxHalfW = Math.max(...boxes.map(b => b.halfW));
        const maxY = Math.max(winHeight - gTextSize, 0);

        // a fixed number of passes, so the same view always gives the same label positions
        for (let pass = 0; pass < 100; pass++) {
            let moved = false;
            for (let i = 0; i < boxes.length; i++) {
                for (let j = i+1; j < boxes.length; j++) {
                    const a = boxes[i].coord;
                    const b = boxes[j].coord;
                    if (b[0]-a[0] >= boxes[i].halfW + maxHalfW + gap)
                        break; // all further labels are even further to the right
                    if (b[0]-a[0] >= boxes[i].halfW + boxes[j].halfW + gap)
                        continue;
                    const overlap = gTextSize + gap - Math.abs(a[1]-b[1]);
                    if (overlap <= 0)
                        continue;
                    // push the upper label up and the lower one down, by half of the overlap each
                    // labels pushed off the canvas would not be drawn at all, so the edges stop them
                    const [upper, lower] = (a[1] <= b[1]) ? [a, b] : [b, a];
                    upper[1] = Math.max(upper[1] - Math.ceil(overlap/2), 0);
                    lower[1] = Math.min(lower[1] + Math.ceil(overlap/2), maxY);
                    moved = true;
                }
            }
            if (!moved)
                break;
        }
    }

    function drawLabels(ctx, labelCoords, winWidth, winHeight, zoomFact, doGrey, hoverIdx) {
        /* given an array of [x, y, text], draw the text. returns bounding
         * boxes as array of [x1, y1, x2, y2]. The label at hoverIdx is drawn bigger and on top. */
        if (labelCoords===undefined)
            return undefined;

        if(DEBUG) console.time("labels");

        // Lazy-init the bitmap cache on first use after a reset.
        // Key: "<text>|<n|g>|<lightMode>|<size>" so light/dark, grey-annot and hover sizes are separate.
        if (!self._labelCache) self._labelCache = {};

        // We need ctx.font set for measureText even though we draw via drawImage below.
        const FONT = "bold "+gTextSize+"px Sans-serif";
        const CACHE_PAD = 8; // padding around each glyph to give room for shadow/stroke bleed

        ctx.save();
        ctx.font = FONT;

        function getLabelBitmap(text, size) {
            /* return {canvas, textWidth} with the label pre-rendered at a font size, cached */
            var cacheKey = text + "|" + (doGrey ? "g" : "n") + "|" + self.lightMode + "|" + size;
            var entry = self._labelCache[cacheKey];
            if (entry)
                return entry;
            var font = "bold "+size+"px Sans-serif";
            ctx.font = font;
            var textWidth = Math.round(ctx.measureText(text).width);
            ctx.font = FONT;
            var oc    = document.createElement('canvas');
            oc.width  = textWidth + CACHE_PAD * 2;
            oc.height = size + CACHE_PAD * 2;
            var octx  = oc.getContext('2d');
            octx.font         = font;
            octx.textBaseline = "top";
            octx.textAlign    = "left";
            if (doGrey===undefined) {
                octx.strokeStyle = "rgba(200, 200, 200, 0.3)";
                octx.lineWidth   = 5;
                octx.miterLimit  = 2;
                octx.fillStyle   = "rgba(0,0,0,0.8)";
                octx.shadowBlur  = 6;
                octx.shadowColor = "white";
                octx.strokeText(text, CACHE_PAD, CACHE_PAD);
                octx.fillText  (text, CACHE_PAD, CACHE_PAD);
            } else {
                octx.fillStyle = self.isLight() ? "rgba(0,0,0,1.0)" : "rgba(255,255,255,1.0)";
                octx.fillText(text, CACHE_PAD, CACHE_PAD);
            }
            entry = { canvas: oc, textWidth: textWidth };
            self._labelCache[cacheKey] = entry;
            return entry;
        }

        var addMargin = 1; // how many pixels to extend the bbox around the text, make clicking easier
        var bboxArr = []; // array of click hit boxes

        for (var i=0; i < labelCoords.length; i++) {
            var coord = labelCoords[i];
            if (coord===null) { // outside of view range, push a null to avoid messing up the order of bboxArr
                bboxArr.push( null );
                continue;
            }

            var origX = coord[0];
            var y     = coord[1];
            var text  = coord[2];

            var entry = getLabelBitmap(text, gTextSize);

            // center label on origX, align top to y (matching original behaviour)
            var x = origX - Math.round(entry.textWidth * 0.5);

            // don't draw labels where the midpoint is off-screen
            if (x<0 || y<0 || x>winWidth || y>winHeight) {
                bboxArr.push( null );
                continue;
            }

            // the hovered label is drawn bigger below, the normal one would show through it
            if (i!==hoverIdx)
                ctx.drawImage(entry.canvas, x - CACHE_PAD, y - CACHE_PAD);

            bboxArr.push( [x-addMargin, y-addMargin, x+entry.textWidth+addMargin, y+gTextSize+addMargin] );
        }

        // the label under the mouse: draw it again on top, bigger, so it is clear which one it is
        if (hoverIdx!==undefined && hoverIdx!==null && bboxArr[hoverIdx]) {
            const coord = labelCoords[hoverIdx];
            const hoverScale = 1.15;
            const big = getLabelBitmap(coord[2], Math.round(gTextSize*hoverScale));
            const bigX = coord[0] - Math.round(big.textWidth * 0.5);
            const bigY = coord[1] - Math.round(gTextSize*(hoverScale-1)/2); // keep it centered on the label
            ctx.drawImage(big.canvas, bigX - CACHE_PAD, bigY - CACHE_PAD);
        }
        ctx.restore();
        if(DEBUG) console.timeEnd("labels");
        return bboxArr;
    }

    // function drawLabels_dom(ctx, labelCoords, isFull) {
    //     /* given an array of [x, y, text], draw the text. returns bounding boxes as array of [x1, y1, x2, y2]  */
    //     for (var i=0; i < labelCoords.length; i++) {
    //         var coord = labelCoords[i];
    //         var x = coord[0];
    //         var y = coord[1];
    //         var text = coord[2];

    //         var div = document.createElement('div');
    //         div.id = id;
    //         //div.style.border = "1px solid #DDDDDD";
    //         div.style.backgroundColor = "rgb(230, 230, 230, 0.6)";
    //         div.style.width = width+"px";
    //         div.style.height = height+"px";
    //         div.style["text-align"]="center";
    //         div.style["vertical-align"]="middle";
    //         div.style["line-height"]=height+"px";
    //     }
    //     ctx.restore();
    //     return bboxArr;
    // }

    // https://stackoverflow.com/questions/5560248/programmatically-lighten-or-darken-a-hex-color-or-rgb-and-blend-colors
    function shadeColor(color, percent) {
        var f=parseInt(color,16),t=percent<0?0:255,p=percent<0?percent*-1:percent,R=f>>16,G=f>>8&0x00FF,B=f&0x0000FF;
        return (0x1000000+(Math.round((t-R)*p)+R)*0x10000+(Math.round((t-G)*p)+G)*0x100+(Math.round((t-B)*p)+B)).toString(16).slice(1);
    }

    function makeCircleTemplates(radius, tileWidth, tileHeight, colors, fatIdx) {
    /* create an off-screen-canvas with the circle-templates that will be stamped later onto the bigger canvas 
     * Returns the canvas. This feels very much like sprites on the AMIGA in the 1980s.
     *
     * returns an object with these attributes:
     *   .off       = off-screen canvas
     *   .selImgIdx = index on off with circle with a black outline only, for the selection
     *   .greyImgIdx= index on off with grey circle for the non-selected cells
     *   .nonFatImgIdx (only when fatIdx is != null) = index on off with grey circle(?) for the non-fattened cells
     */
       var off = document.createElement('canvas'); // not added to DOM, will be gc'ed at some point

       var nonFatImgIdx = 0;

       if (fatIdx!==null) {
           //colCount = 2;
           //colors = [colors[fatIdx], nonFatColorCircles];
            nonFatImgIdx = colors.length;
            colors.push(nonFatColorCircles);
       }

       var colCount = colors.length;

       off.width = (colCount+2) * tileWidth; // "+2" because we have three additional circles at the end
       off.height = tileHeight;
       var ctxOff = off.getContext('2d');

       //pre-render circles into the off-screen canvas.
       for (var i = 0; i < colors.length; ++i) {
           ctxOff.fillStyle = "#"+colors[i];
           ctxOff.beginPath();
           // parameters are: arc(x, y, r, 0, 2*pi)
           ctxOff.arc(i * tileWidth + radius + 1, radius + 1, radius, 0, 2 * Math.PI);
           ctxOff.closePath();
           ctxOff.fill();

           // only draw a pretty shaded outline for very big circles, at extremely high zoom levels
           if (radius > 6) {
               ctxOff.lineWidth=1.0;
               var strokeCol = "#"+shadeColor(colors[i], 0.9);
               //if (fatIdx!==null)
                   //strokeCol = "#000000";
               //else
               ctxOff.strokeStyle=strokeCol;

               ctxOff.beginPath();
               ctxOff.arc(i * tileWidth + radius + 1, radius + 1, radius, 0, 2 * Math.PI);
               ctxOff.closePath();
               ctxOff.stroke();
           }

       }

       // pre-render a circle outline for the selection, quality of anti-aliasing?
       var selImgId = colors.length;
       ctxOff.lineWidth=2;
       ctxOff.strokeStyle= self.isLight() ? "black" : "white";
       ctxOff.beginPath();
       // args: arc(x, y, r, 0, 2*pi)
       ctxOff.arc((selImgId * tileWidth) + radius + 1, radius + 1, radius - 1, 0, 2 * Math.PI);
       ctxOff.closePath();
       ctxOff.stroke();

       // pre-render a grey circle for the non-selection, when something is selected, all the rest is drawn in grey
       let greyImgId = colors.length + 1;
       ctxOff.lineWidth = 1;
       ctxOff.fillStyle = "#b2b2b2";
       ctxOff.beginPath();
       ctxOff.arc((greyImgId * tileWidth) + radius + 1, radius + 1, radius, 0, 2 * Math.PI);
       ctxOff.closePath();
       ctxOff.fill();

    let ret = {};
    ret.off = off;
    ret.selImgIdx = selImgId;
    ret.greyImgIdx = greyImgId;
    ret.nonFatImgIdx = nonFatImgIdx;
    return ret;
    }

    //function blitTwo(ctx, off, pxCoords, coordColors, tileWidth, tileHeight, radius, fatIdx, selImgId) {
    /* blit only the fatIdx circle in color, and all the rest in grey. Also draw selection circles. */
       //var count = 0;
       //for (let i = 0; i < pxCoords.length/2; i++) {
           //var pxX = pxCoords[2*i];
           //var pxY = pxCoords[2*i+1];
           //if (isHidden(pxX, pxY))
               //continue;
           //var col = coordColors[i];
           //if (col===fatIdx)
                //col = 0;
           //else 
                //col = 1;
           //count++;
           //ctx.drawImage(off, col * tileWidth, 0, tileWidth, tileHeight, pxX - radius - 1, pxY - radius - 1, tileWidth, tileHeight);
//
           //if (radius>=5)
               //ctx.drawImage(off, selImgId * tileWidth, 0, tileWidth, tileHeight, pxX - radius -1, pxY - radius-1, tileWidth, tileHeight);
       //}
       //return count;
    //}

    function blitAll(ctx, off, pxCoords, coordColors, tileWidth, tileHeight, radius, selCells, greyIdx, fatIdx, colors) {
   /* blit the circles onto the main canvas, using all colors */
       var count = 0;
       var hasSelection = false;
       if (selCells.size!==0)
           hasSelection = true;

       var col = 0;
       // first draw all the cells of the color 0
       for (let i = 0; i < pxCoords.length/2; i++) {
           var pxX = pxCoords[2*i];
           var pxY = pxCoords[2*i+1];
           if (isHidden(pxX, pxY))
               continue;

           // when a selection is active, draw everything in grey. This only works because the selection is overdrawn afterwards
           // (The selection must be overdrawn later, because otherwise circles shine through the selection)
           col = coordColors[i];
           count++;
           // only draw the cells of entry 0 of the palette first.
           // This is a poor approximation of a z-index, but a real z-index would take way too long.
           // So we're just drawing twice.
           if (col!==0)
               continue
           if (fatIdx===null) {
               if (hasSelection)
                   col = greyIdx;
            }
            else if (!hasSelection && !(fatIdx!=null && fatIdx===col))
                   col = greyIdx;

           ctx.drawImage(off, col * tileWidth, 0, tileWidth, tileHeight, pxX - radius - 1, pxY - radius - 1, tileWidth, tileHeight);
       }

       // then draw all the cells with the colors != 0
       for (let i = 0; i < pxCoords.length/2; i++) {
           var pxX = pxCoords[2*i];
           var pxY = pxCoords[2*i+1];
           if (isHidden(pxX, pxY))
               continue;

           col = coordColors[i];
           if (col===0)
               continue
           if (fatIdx===null) {
               if (hasSelection)
                   col = greyIdx;
            }
            else if (!hasSelection && !(fatIdx!=null && fatIdx===col))
                   col = greyIdx;

           ctx.drawImage(off, col * tileWidth, 0, tileWidth, tileHeight, pxX - radius - 1, pxY - radius - 1, tileWidth, tileHeight);
       }

       if (fatIdx!==null) {
           // do not fatten
           //radius = radius * 2;
           //let templates = makeCircleTemplates(radius, tileWidth, tileHeight, colors, fatIdx);
           //let off = templates.off;
           radius *= 1.5;
           for (let i = 0; i < pxCoords.length/2; i++) {
               col = coordColors[i];
               if (fatIdx!==col)
                   continue;
               var pxX = pxCoords[2*i];
               var pxY = pxCoords[2*i+1];
               if (isHidden(pxX, pxY))
                   continue;
               count++;
               ctx.drawImage(off, col * tileWidth, 0, tileWidth, tileHeight, pxX - radius - 1, pxY - radius - 1, tileWidth, tileHeight);
           }
        }
       return count;
    }

    function copyColorsOnly(coordColors, fatIdx, nonFatImgIdx)
    /* copy numbers in coordColors array to a new array of the same size and keep only fatIdx, set, all others to nonFatImgIdx */
    {
        let newArr = new Array(coordColors.length);
        for (let i=0; i<coordColors.length; i++) {
            let colIdx = coordColors[i];
            if (colIdx===fatIdx)
                newArr[i] = fatIdx;
            else
                newArr[i] = nonFatImgIdx;
        }
        return newArr;
    }


    function drawCirclesDrawImage(ctx, pxCoords, coordColors, colors, radius, alpha, selCells, fatIdx) {
    /* predraw and copy circles into canvas. pxCoords are the centers.  */
       // almost copied from by https://stackoverflow.com/questions/13916066/speed-up-the-drawing-of-many-points-on-a-html5-canvas-element
       // around 2x faster than drawing full circles by using an off-screen canvas

       debug("Drawing "+coordColors.length+" coords with drawImg renderer, radius="+radius);

       var diam = Math.round(2 * radius);
       var tileWidth = diam + 2; // must add one pixel on each side, space for antialising
       var tileHeight = tileWidth; // otherwise circles look cut off

       let templates = makeCircleTemplates(radius, tileWidth, tileHeight, colors, fatIdx);

       let off = templates.off;

       ctx.save();
       if (alpha!==undefined)
           ctx.globalAlpha = alpha;

       let count = 0;
       let origCoordColors = null;
       if (fatIdx!==null) {
           origCoordColors = coordColors;
           coordColors = copyColorsOnly(origCoordColors, fatIdx, templates.nonFatImgIdx);
       }

       if (selCells.size!==0 || fatIdx!==null)
           //colors = makeAllGreyHex(colors.length);
           colors = hexToGrey(colors);
       
       count = blitAll(ctx, off, pxCoords, coordColors, tileWidth, tileHeight, radius, selCells, templates.greyImgIdx, fatIdx, colors);
       if (origCoordColors)
            coordColors = origCoordColors;

       // overdraw the selection on top: as circles with black outlines, scaled 2x so they stand out
       ctx.globalAlpha = 0.7;
       var selImgIdx = templates.selImgIdx;
       var selRadius = radius * 2;
       var selTileSize = selRadius * 2 + 2;
       selCells.forEach(function(cellId) {
           let pxX = pxCoords[2*cellId];
           let pxY = pxCoords[2*cellId+1];
           if (isHidden(pxX, pxY))
                return;
           let col = coordColors[cellId];
           ctx.drawImage(off, col * tileWidth, 0, tileWidth, tileHeight, pxX - selRadius - 1, pxY - selRadius - 1, selTileSize, selTileSize);
           ctx.drawImage(off, selImgIdx * tileWidth, 0, tileWidth, tileHeight, pxX - selRadius - 1, pxY - selRadius - 1, selTileSize, selTileSize);
        });

       ctx.restore();
       return count;
    }

    function hexToInt(colors) {
    /* convert a list of hex values to ints */
        var intList = [];
        for (var i = 0; i < colors.length; i++) {
            var colHex = colors[i];
            var colInt = parseInt(colHex, 16);
            if (colInt===undefined) {
                alert("Illegal color value, not a six-digit hex code: "+colHex);
                intList.push(0);
            }
            else
                intList.push(colInt);
        }
        return intList;
    }

    function makeAllGreyHex(num) {
    /* return a list of num grey hex strings */
        var hexList = [];
        for (var i = 0; i < num; i++) {
            hexList.push("b2b2b2");
        }
        return hexList;
    }

    function drawRectBuffer(ctx, width, height, pxCoords, colorArr, colors, alpha, selCells) {
        /* Draw little rectangles with size 3 using a memory buffer*/
       var canvasData = ctx.getImageData(0, 0, width, height);
       var cData = canvasData.data;

       var rgbColors = null;
       if (selCells.size===0)
           rgbColors = hexToInt(colors);
       else
           rgbColors = makeAllGrey(colors.length);

       var invAlpha = 1.0 - alpha;

       // alpha-blend pixels into array
       for (var i = 0; i < pxCoords.length/2; i++) {
           var pxX = pxCoords[2*i];
           var pxY = pxCoords[2*i+1];
           if (isHidden(pxX, pxY))
               continue;

           var p = 4 * (pxY*width+pxX); // pointer to red value of pixel at x,y

           var oldR = cData[p];
           var oldG = cData[p+1];
           var oldB = cData[p+2];

           var newRgb = rgbColors[colorArr[i]];
           var newR = (newRgb >>> 16) & 0xff;
           var newG = (newRgb >>> 8)  & 0xff;
           var newB = (newRgb)        & 0xff;

           var mixR = ~~(oldR * invAlpha + newR * alpha);
           var mixG = ~~(oldG * invAlpha + newG * alpha);
           var mixB = ~~(oldB * invAlpha + newB * alpha);

           cData[p] = mixR;
           cData[p+1] = mixG;
           cData[p+2] = mixB;
           cData[p+3] = 255; // no transparency... ever?
       }
    }

    /**
     * 
     * @param {WebGL2RenderingContext} ctx 
     * @param {Float32Array} coords 
     * @param {Uint8Array} coordColors 
     * @param {string[]} colors 
     * @param {int|float} radius 
     * @param {float} alpha 
     * @param {Set} selCells 
     * @param {int|null} fatIdx 
     * @param {Matrix4} projection
     */
    function drawCirclesWebGL (ctx, coords, coordColors, colors, radius, alpha, selCells, fatIdx, projection) {
        if(WEBGL_DEBUG) console.time("drawCirclesWebGL");

        // Clear canvas
        ctx.clear(ctx.COLOR_BUFFER_BIT);

        // Set uniforms
        ctx.uniform1f(self.u_Radius, radius);
        ctx.uniformMatrix4fv(self.u_Projection, false, projection.elements);
        ctx.uniform1f(self.u_FatID, fatIdx ?? -1);
        ctx.uniform1f(self.u_AnySelected, selCells.size > 0 ? 1 : 0);

        ctx.uniform1f(self.u_Alpha, alpha);
        ctx.uniform1f(self.u_CanvWidth, self.canvas.width);
        ctx.uniform1f(self.u_CanvHeight, self.canvas.height);
        ctx.uniform1f(self.u_LightMode, self.lightMode);

        // Draw
        if(WEBGL_DEBUG) {
            ctx.finish();
            console.time("draw");
        }
        const count = self.getCount();
        ctx.uniform1f(self.u_Layer, -1);
        ctx.drawArrays(self.ctx.POINTS, 0, count);
        ctx.uniform1f(self.u_Layer, 0);
        ctx.drawArrays(self.ctx.POINTS, 0, count);
        if(fatIdx !== null) {
            // bigger like in the 2D renderer, and at least 1.5 pixels: on datasets with millions of
            // cells the radius is below one pixel and the highlighted cells disappear among the grey ones
            ctx.uniform1f(self.u_Radius, Math.max(radius * 1.5, 1.5));
            ctx.uniform1f(self.u_Layer, 1);
            ctx.drawArrays(self.ctx.POINTS, 0, count);
            ctx.uniform1f(self.u_Radius, radius);
        }
        if(selCells.size > 0) {
            ctx.uniform1f(self.u_Radius, radius * 2);
            ctx.uniform1f(self.u_Layer, 2);
            ctx.drawArrays(self.ctx.POINTS, 0, count);
            ctx.uniform1f(self.u_Radius, radius);
        }
        if(WEBGL_DEBUG) {
            ctx.finish();
            console.timeEnd("draw");
        }
        
        if(WEBGL_DEBUG) console.timeEnd("drawCirclesWebGL");
    }

    function drawBackground(ctx, back) {
        /* draw the background image onto the canvas ctx */
        if (!back)
            return;
        if(DEBUG) console.time("image");

        // When zoomed out, the shown rectangle reaches past the edges of the image. Trim it to the image
        // ourselves: Chrome and Firefox do this, but Safari stretches the image over the whole destination
        // instead. ext/drawImage-clipper.js was meant to catch this, but its feature test uses a canvas
        // as the source, which newer Safaris (seen in 27.2) handle fine, so it switches itself off.
        var img = back.image;
        var a = getSafeRect(img.naturalWidth || img.width, img.naturalHeight || img.height,
            back.sx, back.sy, back.sw, back.sh, back.dx, back.dy, back.dw, back.dh);
        if(DEBUG) console.log("drawImage sx, sy, sw, sh, dx, dy, dw, dh", a);
        if (a[2] > 0 && a[3] > 0)
            ctx.drawImage(img, a[0], a[1], a[2], a[3], a[4], a[5], a[6], a[7]);

        if(DEBUG) console.timeEnd("image");
    }

    function drawPixels(ctx, width, height, pxCoords, coordColors, colors, alpha, selCells, fatIdx) {
        /* draw single pixels into a pixel buffer and copy the buffer into a canvas */

       // by default the canvas has black pixels
       // so not doing: var canvasData = ctx.createImageData(width, height);
       // XX is this really faster than manually zero'ing the array?
       var canvasData = ctx.getImageData(0, 0, width, height);
       var cData = canvasData.data;

       var rgbColors = null;
       if (selCells.size===0)
           rgbColors = hexToInt(colors);
       else
           rgbColors = hexToInt(makeAllGreyHex(colors.length)); // selection is active, all cells are grey, except the selection

       var invAlpha = 1.0 - alpha;

       var count = 0;

       // alpha-blend pixels into array
       for (var i = 0; i < pxCoords.length/2; i++) {
           var pxX = pxCoords[2*i];
           var pxY = pxCoords[2*i+1];
           if (isHidden(pxX, pxY))
               continue;
           var p = 4 * (pxY*width+pxX); // pointer to red value of pixel at x,y

           var valIdx = coordColors[i];

           if (fatIdx!==null) {
               // fattening mode: fat cluster is black, all the rest is blue
               let grey;
               if (valIdx!==fatIdx) {
                   grey = 0xDD;
                   cData[p] = grey;
                   cData[p+1] = grey;
                   cData[p+2] = grey;
               }
               else {
                   // stop all transparency, just overdraw fat blue here
                   cData[p] = 0;
                   cData[p+1] = 0;
                   cData[p+2] = 255;
               }
               cData[p+3] = 255; // no transparency... ever?

           } else {
               // normal colors
               var oldR = cData[p];
               var oldG = cData[p+1];
               var oldB = cData[p+2];

               var newRgb = rgbColors[valIdx];
               var newR = (newRgb >>> 16) & 0xff;
               var newG = (newRgb >>> 8)  & 0xff;
               var newB = (newRgb)        & 0xff;

               var mixR = ~~(oldR * invAlpha + newR * alpha);
               var mixG = ~~(oldG * invAlpha + newG * alpha);
               var mixB = ~~(oldB * invAlpha + newB * alpha);

               cData[p] = mixR;
               cData[p+1] = mixG;
               cData[p+2] = mixB;
               cData[p+3] = 255; // no transparency... ever?
            }
               count++;
       }

       // overdraw the selection as black 3x3 blocks so they're visible at radius=0
        if (fatIdx===null) {
            selCells.forEach(function(cellId) {
               let pxX = pxCoords[2*cellId];
               let pxY = pxCoords[2*cellId+1];
               if (isHidden(pxX, pxY))
                    return;
               for (let dy = -1; dy <= 1; dy++) {
                   for (let dx = -1; dx <= 1; dx++) {
                       let nx = pxX + dx, ny = pxY + dy;
                       if (nx < 0 || nx >= width || ny < 0 || ny >= height) continue;
                       let p = 4 * (ny*width+nx);
                       cData[p] = 0;
                       cData[p+1] = 0;
                       cData[p+2] = 0;
                       cData[p+3] = 255;
                   }
               }
            })
        }

       ctx.putImageData(canvasData, 0, 0);
       return count;
    }

    function findRange(coords) {
    /* find range of pairs-array and return obj with attributes minX/maxX/minY/maxY */
        var minX = 9999999;
        var maxX = -9999999;
        var minY = 9999999;
        var maxY = -9999999;

        for (var i = 0; i < coords.length/2; i++) {
            var x = coords[i*2];
            var y = coords[i*2+1];

            minX = Math.min(minX, x);
            maxX = Math.max(maxX, x);

            minY = Math.min(minY, y);
            maxY = Math.max(maxY, y);
        }

        var obj = {};
        obj.minX = minX;
        obj.maxX = maxX;
        obj.minY = minY;
        obj.maxY = maxY;
        return obj; // not needed, but more explicit
    }

    function clearCanvas(ctx, width, height, transparent = false) {
        if(ctx instanceof CanvasRenderingContext2D){
                // jsperf says this is fastest on Chrome, and still OK-ish in FF
                //if(DEBUG) console.time("clear");
                ctx.save();

                if(transparent) {
                    ctx.clearRect(0, 0, width, height);
                } else {
                    ctx.globalAlpha = 1.0;
                    ctx.fillStyle = self.isLight() ? "rgb(255,255,255)" : "rgb(0, 0, 0)";
                    ctx.fillRect(0, 0, width, height);
                }

                ctx.restore();
                //if(DEBUG) console.timeEnd("clear");
        } else if(ctx instanceof WebGL2RenderingContext){
                ctx.clear(ctx.COLOR_BUFFER_BIT | ctx.DEPTH_BUFFER_BIT);
        } else {
                console.error(`Unsupported Canvas Rendering Context: ${Object.prototype.toString(ctx)}`);
        }
    }

    // -- object methods (=access the self object)

    this.onZoom100Click = function(ev) {
        self.zoom100();
        self.drawDots();
    };

    this.syncChildProjection = function() {
        /* spatial split screen: the other panels have their own projection, copy our zoom/pan to
         * the ones that show the same layout */
        const zr = self.port.projection.pxBounds(self.glRange(), self.canvas.width, self.canvas.height);
        for (const child of self.syncPlots()) {
            if (child.port.projection === self.port.projection)
                continue;
            // the panels can have different clip spaces (different canvas sizes), so go through data coordinates
            const gr = child.glRange();
            const toGlX = (x) => 2 * (x - gr.minX) / (gr.maxX - gr.minX) - 1;
            const toGlY = (y) => 2 * (y - gr.minY) / (gr.maxY - gr.minY) - 1;
            child.port.projection.setBounds(toGlX(zr.minX), toGlX(zr.maxX), toGlY(zr.maxY), toGlY(zr.minY), false);
            child.calcRadius();
        }
    };

    this.glRange = function() {
        /* return the data range that WebGL clip space -1..1 covers */
        return (self.coords && self.coords.glRange) || self.port.initZoom;
    };

    this.setBackground = function(img, noShare) {
        /* set the background image. In split screen, also give it to the other panel if it still
         * shows the same layout as this one. noShare is used for that call, to avoid a loop. */
        if (self.background===undefined || self.background===null)
            self.background = {};
        self.background.image = img;
        if (self.usesWebGL()) {
            self.scaleBackground(self.background, self.port.initZoom, self.port.projection);
        } else if (self.coords) {
            // For canvas-2D, scaleBackground alone isn't enough: setCoords already ran
            // scaleData() with background=null (early return), so coords.px was computed
            // for the un-extended zoomRange.  Now that the image is here, re-run scaleData
            // so it extends zoomRange for aspect-ratio AND recomputes coords.px to match.
            self.scaleData();
        }
        // a split from the URL happens before the image is loaded, so the image arrives here later
        if (noShare || !self.shareBackground)
            return;
        for (const other of self.otherPlots())
            if (other.shareBackground)
                other.setBackground(img, true);
    };

    function getSafeRect(width, height, sx, sy, sw, sh, dx, dy, dw, dh)  {
        if( sw < 0 ) {
          sx += sw;
          sw = Math.abs( sw );
        }
        if( sh < 0 ) {
          sy += sh;
          sh = Math.abs( sh );
        }
        if( dw < 0 ) {
          dx += dw;
          dw = Math.abs( dw );
        }
        if( dh < 0 ) {
          dy += dh;
          dh = Math.abs( dh );
        }
        const x1 = Math.max( sx, 0 );
        const x2 = Math.min( sx + sw, width );
        const y1 = Math.max( sy, 0 );
        const y2 = Math.min( sy + sh, height );
        const w_ratio = dw / sw;
        const h_ratio = dh / sh;

        // the part of the destination that the trimmed source rectangle covers
        return [
            x1, y1, x2 - x1, y2 - y1,
            dx + (x1 - sx) * w_ratio,
            dy + (y1 - sy) * h_ratio,
            (x2 - x1) * w_ratio,
            (y2 - y1) * h_ratio
        ];
    }

    this.scaleBackground = function(background, dataRange, zoomRange) {
        /* determine the (x,y,width,height) in pixels of the current rectangle of the background bitmap on the canvas */
        if (!background)
            return;

        // Find the size of the source image
        const width = background.image.width;
        const height = background.image.height;

        // Find the size of the drawing canvas
        const canvWidth  = self.canvas.width;
        const canvHeight = self.canvas.height;

        // To keep the original image aspect ratio, scale the less restrictive canvas dimension to match the more restrictive one
        const [canvScaleX, canvScaleY] = [width / canvWidth, height / canvHeight];

        const dx = 0;
        const dy = 0;
        const dWidth = canvWidth;
        const dHeight = canvHeight;

        // Since the points should match the background, adjust the zoom range's aspect ratio to match the canvas
        // Since WebGL uses a projection matrix, this is determined differently depending on draw mode, but we will need the pixel range for later.
        let zr;
        if(zoomRange instanceof Matrix4) {
            // The clip space -1..1 covers glRange, which has the canvas shape for keepAspectRatio
            // coords but the data shape otherwise. Make the projection show data units at the same
            // size on both axes, extending (never cropping) the view.
            const glRange = self.glRange();
            const glRatio = (glRange.maxX - glRange.minX) / (glRange.maxY - glRange.minY);
            const newViewHeight = zoomRange.width * glRatio * canvHeight / canvWidth;
            if(newViewHeight >= zoomRange.height) {
                // Extend zoom range height to match width
                const viewYMidpoint = (zoomRange.top + zoomRange.bottom) / 2;

                const newBottom = viewYMidpoint - newViewHeight / 2;
                const newTop = viewYMidpoint + newViewHeight / 2;

                zoomRange.setBounds(zoomRange.left, zoomRange.right, newTop, newBottom, false);
            } else {
                // Extend zoom range width to match height
                const newViewWidth = zoomRange.height / glRatio * canvWidth / canvHeight;
                const viewXMidpoint = (zoomRange.right + zoomRange.left) / 2;

                const newLeft = viewXMidpoint - newViewWidth / 2;
                const newRight = viewXMidpoint + newViewWidth / 2;

                zoomRange.setBounds(newLeft, newRight, zoomRange.top, zoomRange.bottom, false);
            }

            zr = zoomRange.pxBounds(glRange, canvWidth, canvHeight);
        } else {
            const viewWidth = zoomRange.maxX - zoomRange.minX;
            const viewHeight = zoomRange.maxY - zoomRange.minY;
            
            if (canvScaleX > canvScaleY) {
                // Extend zoom range height to match width
                const newViewHeight = viewWidth * canvHeight / canvWidth;
                const viewYMidpoint = (zoomRange.maxY + zoomRange.minY) / 2;

                const newMinY = viewYMidpoint - newViewHeight / 2;
                const newMaxY = viewYMidpoint + newViewHeight / 2;

                zoomRange.minY = newMinY;
                zoomRange.maxY = newMaxY;
            } else {
                // Extend zoom range width to match height
                const newViewWidth = viewHeight * canvWidth / canvHeight;
                const viewXMidpoint = (zoomRange.maxX + zoomRange.minX) / 2;

                const newMinX = viewXMidpoint - newViewWidth / 2;
                const newMaxX = viewXMidpoint + newViewWidth / 2;

                zoomRange.minX = newMinX;
                zoomRange.maxX = newMaxX;
            }

            zr = zoomRange;
        }

        // Find the size of the data
        const coordHeight = dataRange.maxY - dataRange.minY;
        const coordWidth = dataRange.maxX - dataRange.minX;

        const scaleX = width / coordWidth; // this is px/dataUnit to convert background image pixels to canvas pixels
        const scaleY = height / coordHeight;

        const sx1 = zr.minX * scaleX; // sx = x position on source image
        const sx2 = zr.maxX * scaleX;

        const sy1 = (coordHeight - zr.maxY) * scaleY; // Y-positions must be subtracted from coordHeight - y axis is flipped!
        const sy2 = (coordHeight - zr.minY) * scaleY; // Our y-axis is always flipped!

        const sWidth = sx2 - sx1; // size of slice of background image that is currently shown, in source pixels
        const sHeight = sy2 - sy1;
        

        background.sx = sx1;
        background.sy = sy1;
        background.sw = sWidth;
        background.sh = sHeight;

        background.dx = dx;
        background.dy = dy;
        background.dw = dWidth;
        background.dh = dHeight;

        // If we're using WebGL, we only need to redraw the background when we rescale it, so we'll do that here
        // if(this.usesWebGL()) {
        //     clearCanvas(this.bgCtx, this.bgCanvas.width, this.bgCanvas.height);
        //     drawBackground(this.bgCtx, background);
        // }
    }

    this.scaleData = function() {
       /* scale coords and labels to current zoom range, write results to pxCoords and pxLabels */
       if (!self.coords) // window resize can call this before coordinates are loaded.
           return;

        if(self.usesWebGL()) return;

        var borderMargin = self.port.radius;
        self.calcRadius();

        let w = self.canvas.width;
        let h = self.canvas.height;

        // Use a local AR-corrected copy of zoomRange so port.zoomRange stays clean
        // (tracking only user zoom/pan). scaleBackground mutates the copy to extend
        // for aspect-ratio correction; calling scaleData multiple times at different
        // canvas sizes no longer compounds the extension.
        let arZr = Object.assign({}, self.port.zoomRange);
        self.scaleBackground(self.background, self.port.initZoom, arZr);
        // For keepAspectRatio datasets without a background image, extend the
        // underutilized canvas dimension to show more data rather than leaving white
        // margins — mirrors what scaleBackground does for image-backed datasets.
        const keepAR = self.coords.keepAspectRatio && !self.background;
        if (keepAR) {
            const viewW = arZr.maxX - arZr.minX;
            const viewH = arZr.maxY - arZr.minY;
            if (viewW / w > viewH / h) {
                // X is limiting (landscape data in portrait canvas): expand Y view
                const newViewH = viewW * h / w;
                const midY = (arZr.minY + arZr.maxY) / 2;
                arZr.minY = midY - newViewH / 2;
                arZr.maxY = midY + newViewH / 2;
            } else {
                // Y is limiting: expand X view
                const newViewW = viewH * w / h;
                const midX = (arZr.minX + arZr.maxX) / 2;
                arZr.minX = midX - newViewW / 2;
                arZr.maxX = midX + newViewW / 2;
            }
        }
        self.coords.px = scaleCoords(self.coords.orig, borderMargin, arZr, w, h, self.coords.aspectRatio, keepAR);
        if (self.coords.lines)
            self.coords.pxLines = scaleLines(self.coords.lines, arZr, self.canvas.width, self.canvas.height);
        self.scalingDone = true;
    }

    this.setCoordsWebGL = function() {
        /* Scale coords and labels to fit to WebGL clip space. Bind the results to the a_Position attribute */

        // Scale coordiantes to clip space
        const coords = scaleCoordsWebGL(self.coords.orig);
        self.coords.gl = coords;

        if(WEBGL_DEBUG) {
            self.ctx.finish();
            console.time("Bind Position Buffer");
        }
        self.bindBuffer(2, self.a_Position, self.coords.gl, self.ctx.FLOAT);
        if(WEBGL_DEBUG) console.timeEnd("Bind Position Buffer");

        // Initialize dynamic data
        self.calcRadius();
        self.scalingDone = true;
    }

    /**
     * Bind the vertex buffer to the given attribute and populate it with the given data
     * TODO: Find a way to not create new buffers every time
     * 
     * @param {Number} vec_size Number of elements in each attribute entry
     * @param {*} attribute Location of the attribute
     * @param {*} data Data to set in the attribute
     * @param {*} type Type of data being sent
     * @param {boolean} normalize Whether or not to normalize the data (only works with some types)
     */
    this.bindBuffer = (vec_size, attribute, data, type, normalize = false) => {
        // Safety check: this only makes sense in WebGL space
        if(!self.usesWebGL()) {
            throw new Error("Error: Attempted to bind buffer outside of WebGL drawing mode");
        }

        const buffer = this.ctx.createBuffer();
        this.ctx.bindBuffer(this.ctx.ARRAY_BUFFER, buffer);
        this.ctx.bufferData(this.ctx.ARRAY_BUFFER, data, this.ctx.STATIC_DRAW);
        this.ctx.vertexAttribPointer(attribute, vec_size, type, normalize, 0, 0);
    }

    this.readyToDraw = function() {
        return (self.scalingDone)
    }

    this.setTopLeft = function(top, left) {
        /* set top and left position in pixels of the canvas */
        self.top = top;
        self.left = left; // keep an integer version of these numbers
        self.div.style.top = top+"px";
        self.div.style.left = left+"px";

        self.setSize(self.width, self.height, false); // resize the various buttons
    }

    function gridShape(n, width, height) {
        /* return {cols, rows} for n panels in width x height: the shape that gives the panels the
         * largest smaller side. Two panels are always side by side, like split screen always was. */
        if (n <= 2)
            return {cols: n, rows: 1};
        let best = null;
        for (let cols = 1; cols <= n; cols++) {
            const rows = Math.ceil(n / cols);
            const side = Math.min(width / cols, height / rows);
            if (best===null || side >= best.side)
                best = {cols, rows, side};
        }
        return {cols: best.cols, rows: best.rows};
    }

    function hasToolbar() {
        /* true if our group shows its controls in a bar above the panels, see setToolbar() */
        return Boolean(self.group && self.group.bar);
    }

    function groupPanelsHeight() {
        /* height of the panels of our group together, without the toolbar */
        return self.group.height - (hasToolbar() ? gToolbarHeight : 0);
    }

    function moveControls(plot, toBar) {
        /* move the tool and zoom buttons of a panel into our group's toolbar, laid out in a row,
         * or back onto the panel, where they are shown only if it is the active one */
        const g = self.group;
        for (const ctrlDiv of [plot.toolDiv, plot.zoomDiv]) {
            // the buttons are separated by a line, at the bottom when in a column, at the right in a row
            for (const button of ctrlDiv.children) {
                const sep = toBar ? button.style.borderBottom : button.style.borderRight;
                button.style.borderBottom = toBar ? "" : sep;
                button.style.borderRight = toBar ? sep : "";
            }
            if (toBar) {
                ctrlDiv.style.position = "static";
                ctrlDiv.style.display = "flex";
                g.barCtrls.appendChild(ctrlDiv);
            } else {
                ctrlDiv.style.position = "absolute";
                ctrlDiv.style.display = (plot===g.active) ? "block" : "none";
                plot.div.appendChild(ctrlDiv);
            }
        }
    }

    function moveSliders(plot, toBar) {
        /* move the radius/transparency sliders of a panel into our group's toolbar, side by side, or back */
        const sliderDiv = plot.sliderDiv;
        const [radiusCont, alphaCont] = sliderDiv.children;
        if (toBar) {
            sliderDiv.style.position = "relative";
            sliderDiv.style.top = "";
            sliderDiv.style.right = "";
            sliderDiv.style.width = "380px";
            sliderDiv.style.height = "20px";
            sliderDiv.style.backgroundColor = "transparent";
            alphaCont.style.top = "5px";
            alphaCont.style.left = "195px";
            self.group.bar.insertBefore(sliderDiv, self.group.barHint);
        } else {
            sliderDiv.style.position = "absolute";
            sliderDiv.style.right = "5px";
            sliderDiv.style.width = "200px";
            sliderDiv.style.height = "41px";
            sliderDiv.style.backgroundColor = plot.isLight() ? "rgba(255,255,255,0.75)" : "rgba(30,30,30,0.7)";
            alphaCont.style.top = "23px";
            alphaCont.style.left = "5px";
            plot.div.appendChild(sliderDiv);
        }
    }

    this.setToolbar = function(show) {
        /* grid mode: show the tool, zoom and slider controls in one bar above all panels, so they
         * do not cover the panels when these are small. The zoom buttons act on the active panel,
         * the others on all panels. show=false puts them back onto the panels. */
        const g = self.group;
        if (g===null || show===hasToolbar())
            return;
        const sliderPlot = g.plots.find((p) => p.sliderDiv);
        if (show) {
            const bar = document.createElement('div');
            bar.id = "mpToolbar";
            bar.style.cssText = "position:absolute; display:flex; align-items:center; gap:12px; padding:0 4px; box-sizing:border-box; overflow:hidden";
            bar.style.height = gToolbarHeight+"px";
            bar.style.backgroundColor = self.isLight() ? "rgb(240, 240, 240)" : "rgb(25, 25, 25)";

            const ctrls = document.createElement('div');
            ctrls.style.cssText = "display:flex; gap:12px";
            bar.appendChild(ctrls);

            const hint = document.createElement('div');
            hint.style.cssText = "margin-left:auto; font-size:11px; color:#888; white-space:nowrap";
            hint.textContent = "Zoom buttons and mouse wheel apply to the outlined panel";
            bar.appendChild(hint);

            g.plots[0].div.parentNode.appendChild(bar);
            g.bar = bar;
            g.barCtrls = ctrls;
            g.barHint = hint;
            moveControls(g.active, true);
            if (sliderPlot)
                moveSliders(sliderPlot, true);
        } else {
            moveControls(g.active, false);
            if (sliderPlot)
                moveSliders(sliderPlot, false);
            g.bar.remove();
            g.bar = null;
        }

        for (const p of g.plots) {
            if (p.closeButton) {
                p.closeButton.textContent = show ? "\u00d7" : "Close";
                p.closeButton.title = show ? "Close this panel" : "";
                p.closeButton.style.top = show ? "4px" : "10px";
                p.closeButton.style.padding = show ? "0px 6px" : "3px";
            }
            if (p.watermark)
                p.setWatermark(p.watermark.textContent);
        }
        self.setSize(g.width, g.height, true);
    };

    this.quickResize = function(width, height, onePanel) {
       /* resize the canvas and move the status line, don't rescale or draw.
        * In a group of panels, width and height are the size of all panels together: they are laid
        * out as a grid from the position of the first panel, and each is resized to its cell.
        * onePanel=true is used for that, to resize only this panel. */
       if (self.group && !onePanel) {
           const g = self.group;
           g.width = width;
           g.height = height;
           const barHeight = hasToolbar() ? gToolbarHeight : 0;
           if (hasToolbar()) {
               g.bar.style.top = g.top+"px";
               g.bar.style.left = g.left+"px";
               g.bar.style.width = width+"px";
           }
           const shape = gridShape(g.plots.length, width, height-barHeight);
           width = width / shape.cols;
           height = (height-barHeight) / shape.rows;
           const top = g.top + barHeight;
           const left = g.left;
           g.plots.forEach((p, i) => {
               p.setPos(top + Math.floor(i / shape.cols) * height, left + (i % shape.cols) * width);
               p.statusLine.style.display = (i===0 ? "" : "none");
               if (p!==self)
                   p.setSize(width, height, true, true);
           });
       }

       let canvHeight = height - gStatusHeight;

       self.div.style.width = width+"px";
       self.div.style.height = height+"px";

       // canvDiv wraps the canvas stack; its height excludes the status bar
       self.canvDiv.style.width = width+"px";
       self.canvDiv.style.height = canvHeight+"px";

       if (self.closeButton) {
           self.closeButton.style.left = (width - (hasToolbar() ? gToolbarCloseFromRight : gCloseButtonFromRight))+"px";
       }

       // css and actual canvas sizes: these must be identical, otherwise canvas gets super slow
       self.canvas.style.width = width+"px";
       self.width = width;
       self.height = height;
       self.canvas.height = canvHeight;
       self.canvas.width = width;
       self.canvas.style.height = canvHeight+"px";
       if(self.usesWebGL()) {
           self.bgCanvas.width = width;
           self.bgCanvas.height = canvHeight;
           self.bgCanvas.style.width = width+"px";
           self.bgCanvas.style.height = canvHeight+"px";

           self.labelCanvas.width = width;
           self.labelCanvas.height = canvHeight;
           self.labelCanvas.style.width = width+"px";
           self.labelCanvas.style.height = canvHeight+"px";
       }
       self.zoomDiv.style.top = (height-gZoomFromBottom)+"px";
       self.zoomDiv.style.left = (gZoomFromLeft)+"px";

       // move status line, dataset name and radius/transparency sliders
       // with several panels, only the first one shows its status bar, below all panels
       var statusDiv = self.statusLine;
       statusDiv.style.top = ((self.group ? groupPanelsHeight() : height)-gStatusHeight)+"px";
       statusDiv.style.width = (self.group ? self.group.width : width)+"px";

       self.titleDiv.style.top = ((self.group ? groupPanelsHeight() : height)-gStatusHeight-gTitleSize-4)+"px";

       if (self.sliderDiv)
           self.refreshSliderPos(false);

       var flipCont = document.getElementById("mpFlipbookCont");
       if (flipCont) {
           flipCont.style.bottom = "";
           flipCont.style.top = (height-gStatusHeight-gSliderFromBottom-45)+"px";
       }

    }

    this.refreshSliderPos = function(nearBottom) {
        /* reposition the slider div. nearBottom=true: just above status bar (single mode / right panel).
         * nearBottom=false: above the dataset title (left panel in split mode). */
        if (!self.sliderDiv || hasToolbar()) return;
        self.sliderDiv.style.bottom = "";
        if (nearBottom) {
            var sliderH = self.sliderDiv.offsetHeight || 38;
            self.sliderDiv.style.top = (self.height - gStatusHeight - sliderH - 4) + "px";
        } else {
            self.sliderDiv.style.top = (self.height - gStatusHeight - gSliderFromBottom) + "px";
        }
    };

    this.setPos = function(top, left) {
       /* position canvas. Does not affect child  */
       if (top) {
          self.top = top;
          self.div.style.top = top+"px";
       }
       if (left) {
          self.left = left;
          self.div.style.left = left+"px";
       }
    }

    this.setSize = function(width, height, doRedraw, onePanel) {
        /* resize canvas on the page re-scale the data and re-draw, unless doRedraw is false.
         * In a group, the size is that of all panels, unless onePanel is true, see quickResize() */
        if (width===null) {
            width = self.div.getBoundingClientRect().width;
        }

        self.quickResize(width, height, onePanel);

        if(self.usesWebGL()) {
            // If we're drawing using WebGL, we have to reset the viewport
            this.ctx.viewport(0, 0, this.canvas.width, this.canvas.height);
            // keepAspectRatio coords bake canvas dimensions, so recompute after resize
            if (self.coords && self.coords.keepAspectRatio && self.coords.orig)
                self.setCoordsWebGL();
        }else {
            // If we're drawing using CanvasRenderingContext2D, coordinate pixels must be recalculated
            if (self.coords) self.scaleData();
        }

        //    if (doRedraw===undefined || doRedraw===true)
        self.drawDots();
    };

    this.setCoords = function(coords, clusterLabels, coordInfo, opts) {
       /* specify new coordinates of circles to draw, an array of (x,y) coordinates */
       /* Scale data to current screen dimensions */
       /* clusterLabels is optional: array of [x, y, labelString]*/
       /* minX, maxX, etc are optional
        * opts are optional arguments like radius, alpha etc, see initPlot/args */
       self.scalingDone = false;
       if (coords.length === 0)
           alert("cbDraw-setCoords called with no coordinates");

       var minX = coordInfo.minX;
       var maxX = coordInfo.maxX;
       var minY = coordInfo.minY;
       var maxY = coordInfo.maxY;
       var useRaw = coordInfo.useRaw;

       var coordOpts = cloneObj(self.globalOpts);
       copyObj(opts, coordOpts);

       var oldRadius = self.port.initRadius;
       var oldAlpha  = self.port.initAlpha;
       var oldLabels = self.plotPxLabels;
       self.port = {};
       self.initPort(coordOpts);
       if (oldRadius)
           self.port.initRadius = oldRadius;
       if (oldAlpha)
           self.port.initAlpha = oldAlpha;
       self.coords = {};

       self.coords.origAll = undefined;

       var newZr = {};
       if (minX===undefined || maxX===undefined || minY===undefined || maxY===undefined)
           newZr = findRange(coords);
       else {
           newZr = {minX:minX, maxX:maxX, minY:minY, maxY:maxY};
       }

       // switch off any moving of the spots to the minimum position
       if (useRaw) {
           newZr.minX = 0.0;
           newZr.minY = 0.0;
       }

       // we need the maximal min-max ranges of the original coordinates for later
       copyObj(newZr, self.port.initZoom);
       // the current min-max ranges of the values are the maximal values, so copy them = zoom 100%
       copyObj(newZr, self.port.zoomRange);

       self.coords.orig = coords;
       self.coords.coordInfo = coordInfo; // we need to find out the label of the coords
       self.plotLabels = clusterLabels;
       if (coordInfo.aspectRatio)
           self.coords.aspectRatio = coordInfo.aspectRatio;
       if (coordInfo.keepAspectRatio)
           self.coords.keepAspectRatio = coordInfo.keepAspectRatio;

       var count = 0;

        if(self.usesWebGL()) {
            count = coords.length / 2;
        } else {
            for (var i = 0; i < coords.length/2; i++) {
                var cellX = coords[i*2];
                var cellY = coords[i*2+1];
                if (!(isHidden(cellX, cellY)))
                    count++;
            }
        }

       setStatus(count+ (self.usesWebGL() ? " " : " visible ") + self.gSampleDescription+"s loaded");

       if (opts.lines)
           self._setLines(opts["lines"], opts);

        // the selection survives a layout change, but not a change of the cell count
        self.selCells.resize(self.getCount());

        if(self.usesWebGL()) {
            self.setCoordsWebGL();

            // Initialize per-cell selection and hidden buffers
            self._bindSelected();

            self.coords.hidden = missingCoordFlags();
            self.bindBuffer(1, self.a_Hidden, self.coords.hidden, self.ctx.UNSIGNED_BYTE);
        } else {
            self.scaleData();
        }
    };

    function missingCoordFlags() {
        /* return 1 for each cell without a coordinate in this layout (HIDCOORD), 0 otherwise. In WebGL,
         * these cells are hidden with the a_Hidden flags, otherwise they would all be drawn and
         * selected at the point (HIDCOORD,HIDCOORD), which is inside large layouts, e.g. spatial ones. */
        const orig = self.coords.orig;
        const flags = new Uint8Array(self.getCount());
        for (let i = 0; i < flags.length; i++)
            if (orig[2*i]===HIDCOORD && orig[2*i+1]===HIDCOORD)
                flags[i] = 1;
        return flags;
    }

    this.setLabelCoords = function(labelCoords) {
        /* set the label coords and return true if there were any labels before */
        var hadLabelsBefore = (self.plotLabels && self.plotLabels.length > 0);
        self.plotLabels = labelCoords;
        return hadLabelsBefore;
    };

    this.setColorArr = function(colorArr, fromTwin) {
    /* set the color array, one array with one integer color-index per coordinate */
       self.col.arr = colorArr;

        // When using WebGL, this involves calculating and binding the color buffer
        if(self.usesWebGL()) {
            this.bindColors();
        }
        // split screen panels that always show the same colors, see cellBrowser.js twoValLinkColors()
        if (self.colorTwin && !fromTwin)
            self.colorTwin.setColorArr(colorArr, true);
        if (!fromTwin)
            for (const other of self.colorPlots())
                if (other!==self)
                    other.setColorArr(colorArr, true);
    };

    this.setColors = function(colors, fromTwin) {
    /* set the colors, one for each color-index in setColorArr(a). colors is an
     * array of six-digit hex strings. Not #-prefixed! */
       self.col.pal = colors;
       if (self.colorTwin && !fromTwin)
           self.colorTwin.setColors(colors, true);
       if (!fromTwin)
           for (const other of self.colorPlots())
               if (other!==self)
                   other.setColors(colors, true);

       if (self.flipBookEl) {
           $(self.flipBookEl).slider({
                //"orientation" : "vertical",
                "value": 1,
                "min"  : 1,
                "max"  : colors.length,
                "step" : 1, 
                "slide": onChangeFlipBook
           });
           $(self.flipBookEl).on("slidestart", onChangeFlipBook);
        }

        if(self.usesWebGL()) {
            this.bindColors();
        }
    };

    // If using webGL, calculates what points have what colors.
    // Also calculates depth values, which are related to color
    this.bindColors = function() {
        if(!self.usesWebGL()) {
            return;
        }

        const colors = self.col.pal;
        const colorArr = self.col.arr;

        // Safety check: Cannot parse colors if colors or colorArr have not been defined yet
        if(colors === undefined || colors === null || colorArr === undefined || colorArr === null) {
            return;
        }

        if(WEBGL_DEBUG) console.time("Parse Colors");

        // Convert all hex numbers to a format WebGL can use
        const colorRGB = colors.map(function (hex) {
            let intHex = parseInt(hex, 16);
            let red = (intHex & 0xff0000) >> 16;
            let green = (intHex & 0x00ff00) >> 8;
            let blue = (intHex & 0x0000ff) >> 0;
            return [red, green, blue];
        });

        // Now find the color of each point
        const colorBuf = new Uint8Array(colorArr.length * 3);
        const maxPalIdx = colorRGB.length - 1;
        for(let i = 0; i < colorArr.length; i++) {
            const rgb = colorRGB[Math.min(colorArr[i], maxPalIdx)];
            colorBuf[i*3]   = rgb[0];
            colorBuf[i*3+1] = rgb[1];
            colorBuf[i*3+2] = rgb[2];
        }
        if(WEBGL_DEBUG) console.timeEnd("Parse Colors");

        // Bind RGB color buffer (normalized, vec3)
        self.bindBuffer(3, self.a_Color, colorBuf, self.ctx.UNSIGNED_BYTE, true);

        // Bind raw color indices as floats so any number of colors is handled correctly
        self.bindBuffer(1, self.a_ColID, Float32Array.from(colorArr), self.ctx.FLOAT, false);
    }

    // No-op: layer computation has been moved into the vertex shader.
    // Kept to avoid breaking any external callers.
    this.bindLayers = function(length = this.getCount()) { return; }

    // Upload the a_Selected buffer to GPU. Called whenever selCells changes.
    this._bindSelected = function() {
        if(!self.usesWebGL()) return;
        if(this.selCells.flags.length === 0) return; // no coords yet
        this.bindBuffer(1, this.a_Selected, this.selCells.flags, this.ctx.UNSIGNED_BYTE);
    }

    this.calcRadius = function() {
        /* calculate the radius from current zoom factor and set radius, alpha and zoomFact in self.port */
        // make the circles a bit smaller than expected

        // Zoom factor is calculated differently depending on whether or not WebGL is being used
        let zoomFact;

        if(self.usesWebGL()) {
            const p = self.port.projection;
            const initSpan = 2;
            const currentSpan = p.width;
            zoomFact = initSpan / currentSpan;
        } else {
            var zr = self.port.zoomRange;
            var iz = self.port.initZoom;
            var initSpan = iz.maxX-iz.minX;
            var currentSpan = zr.maxX-zr.minX;
            zoomFact = initSpan/currentSpan;
        }
        var initAlpha = self.port.initAlpha;
        
        // both radius and alpha can be change by a 'multiplier'
        var alphaMult = self.port.alphaMult || 1.0;
        var radiusMult = self.port.radiusMult || 1.0;

        var baseRadius = self.port.initRadius;
        if (baseRadius===0)
            baseRadius = 0.7;

        const newRadius = baseRadius * Math.sqrt(zoomFact) * radiusMult;
        const radius = self.usesWebGL() ? newRadius : Math.floor(newRadius);

        // the higher the zoom factor, the higher the alpha value
        var zoomFrac = Math.min(1.0, zoomFact/100.0); // zoom as fraction, max is 1.0
        var alpha = initAlpha + 3.0*zoomFrac*(1.0 - initAlpha);
        alpha = Math.min(0.8, alpha)*alphaMult;
        debug("Zoom factor: ", zoomFact, ", Radius: "+radius+", alpha: "+alpha);

        if (self.onRadiusAlphaChange)
            self.onRadiusAlphaChange(radiusMult, alphaMult);

        self.port.zoomFact = zoomFact;
        self.port.alpha = alpha;
        self.port.alphaMult = alphaMult;
        self.port.radius = radius;
        self.port.radiusMult = radiusMult;
    }

    this.drawSvg = function(alpha, radius, coords, colArr, pal) {
        self.svgLines = [];
        var plotHeight = self.canvas.height;
        var plotWidth = self.canvas.width;
        var width = plotWidth+self.svgLabelWidth;
        var height = 1500; // enough space for 100 lines in the legend
        self.svgLines.push("<svg  xmlns='http://www.w3.org/2000/svg' height='"+height+"' width='"+width+"'>\n");
        if (self.usesWebGL())
            coords = glCoordsToPx(coords, plotWidth, plotHeight);
        drawCirclesSvg(self.svgLines, coords, colArr, pal, radius, alpha, self.selCells);
        if (self.doDrawLabels===true && self.plotLabels!==null && self.plotLabels!==undefined)
            drawLabelsSvg(self.svgLines, self.plotPxLabels, plotWidth, plotHeight, self.port.zoomFact);
        // axis lines
        self.svgLines.push('<line x1="2" y1="2" x2="2" y2="'+plotHeight+'" stroke="black" stroke-width="2"/>');
        self.svgLines.push('<line x1="2" y1="2" x2="'+plotWidth+'" y2="2" stroke="black" stroke-width="2"/>');

        // draw axis labels
        var initZoom = self.port.initZoom;
        // x axis
        self.svgLines.push("<text font-family='sans-serif' font-size='"+(gTextSize)+"' fill='black' text-anchor='left' x='"+10+"' y='"+(gTextSize+20)+"'>"+initZoom.minY+"</text>");
        self.svgLines.push("<text font-family='sans-serif' font-size='"+(gTextSize)+"' fill='black' text-anchor='left' x='"+10+"' y='"+(plotHeight-gTextSize-2)+"'>"+initZoom.maxY+"</text>");
        // y axis
        self.svgLines.push("<text font-family='sans-serif' font-size='"+(gTextSize)+"' fill='black' text-anchor='left' x='"+10+"' y='"+(gTextSize+3)+"'>"+initZoom.minX+"</text>");
        self.svgLines.push("<text font-family='sans-serif' font-size='"+(gTextSize)+"' fill='black' text-anchor='left' x='"+(plotWidth-40)+"' y='"+(gTextSize+3)+"'>"+initZoom.maxX+"</text>");
        return;
    }

    this.drawDots = function(doSvg) {
        /* draw coordinates to canvas with current colors. In a group of panels, a change often redraws
         * all of them, e.g. adding a panel or loading a layout into one, so there the drawing is done
         * only once, at the next frame. */
        if (self.group===null || doSvg!==undefined)
            return self.drawDotsNow(doSvg);
        self.drawCount = (self.drawCount || 0) + 1; // see drawDotsNow
        if (!self.drawFrame)
            self.drawFrame = requestAnimationFrame(function() {
                self.drawFrame = null;
                if (self.div.isConnected) // not if the panel was closed in the meantime
                    self.drawDotsNow();
            });
    };

    this.drawDotsNow = function(doSvg) {
        /* draw coordinates to canvas with current colors, right away */
        if (self._suppressDraw) return;
        // nothing can be drawn with WebGL until the browser restores the context. SVG export does not need it.
        if (self.glContextLost && doSvg===undefined) return;
        self.drawCount = (self.drawCount || 0) + 1; // lets onMouseMove see if a callback already redrew
        if(DEBUG) console.time("draw");

        self.clear();

        var radius = self.port.radius;
        var alpha = self.port.alpha;
        var zoomFact = self.port.zoomFact;
        var coords = self.usesWebGL() ? self.coords.gl : self.coords.px;
        var pal = self.col.pal;
        var colArr = self.col.arr;
        var count = 0;

        if (self.coords.orig === null)
            return; // no data loaded yet (e.g. heatmap-only dataset)
        if (alpha===undefined)
             alert("internal error: alpha is not defined");
        if (coords===null)
             alert("internal error: cannot draw if coordinates are not set yet");
        if (colArr && colArr.length !== (coords.length>>1))
            alert("internal error: cbDraw.drawDots - colorArr is not 1/2 of coords array. Got "+pal.length+" color values but coordinates for "+(coords.length/2)+" cells.");

        if (doSvg!==undefined) {
            self.drawSvg(alpha, radius, coords, colArr, pal);
            return;
        }

        // Draw background
        // When using WebGL, we use a different canvas and different viewport
        if(self.usesWebGL()) {
            this.scaleBackground(self.background, self.port.initZoom, self.port.projection);
            drawBackground(self.bgCtx, self.background);
        } else {
            drawBackground(self.ctx, self.background);
        }

        // cell outlines instead of the dots, if the layout has them and the cells are big enough on the screen
        const outlineState = outlinesWanted() ? outlineSets() : null;
        updateOutlineHint(outlineState!==null);
        if (outlineState && outlineState.complete) {
            count = drawOutlineSets(outlineState.sets);
        }
        else if (!self.usesWebGL() && radius===0) {
            count = drawPixels(self.ctx, self.canvas.width, self.canvas.height, coords,
                colArr, pal, alpha, self.selCells, self.fatIdx);
        }

        else if (!self.usesWebGL() && (radius===1 || radius===2)) {
            count = drawRect(self.ctx, coords, colArr, pal, radius, alpha, self.selCells, self.fatIdx);
        }
        else {
            switch (self.mode) {
                case 0:
                    count = drawCirclesStupid   (self.ctx, coords, colArr, pal, radius, alpha, self.selCells, self.fatIdx);
                    break;
                case 1:
                    count = drawCirclesDrawImage(self.ctx, coords, colArr, pal, radius, alpha, self.selCells, self.fatIdx);
                    break;
                case 2:
                    count = drawCirclesWebGL    (self.ctx, coords, colArr, pal, radius, alpha, self.selCells, self.fatIdx, self.port.projection);
                default:
                    break;
            }
        }
        // tiles of outlines that are still loading: their cells are shown as dots, the loaded ones on top
        if (outlineState && !outlineState.complete && outlineState.sets.length!==0)
            drawOutlineSets(outlineState.sets);

        self.count = count;

        if(DEBUG) console.timeEnd("draw");

        if (self.coords.lines) {
            if(DEBUG) console.time("draw lines");
            // If we're using webGL, we must scale the lines and draw to a separate canvas
            if(self.usesWebGL()) {
                const projZoom = self.port.projection.pxBounds(self.glRange(), self.canvas.width, self.canvas.height);
                self.coords.pxLines = scaleLines(self.coords.lines, projZoom, self.canvas.width, self.canvas.height);
                drawLines(self.labelCtx, self.coords.pxLines, self.canvas.width, self.canvas.height, self.coords.lineAttrs);
            } else if(self.coords.pxLines) {
                drawLines(self.ctx, self.coords.pxLines, self.canvas.width, self.canvas.height, self.coords.lineAttrs);
            }
            if(DEBUG) console.timeEnd("draw lines");
        }

        if (self.doDrawLabels || self.coords.coordInfo.annots!==undefined) {
            self.drawLabels();
        }

        if (self.axes)
            self.drawAxes();

        if (self.group && self.group.active===self)
            for (const other of self.otherPlots())
                other.drawDots();
    };

    // ---- cell outlines (segmentation polygons), e.g. from Xenium, drawn instead of the dots when zoomed in ----

    function dataToPx() {
        /* return functions x() and y() that convert data coordinates (coords.orig) to canvas pixels, the way
         * the dots are drawn, and kx, ky, the pixels per data unit. null if the plot was not scaled yet. */
        const w = self.canvas.width;
        const h = self.canvas.height;
        if (self.usesWebGL()) {
            const zr = self.port.projection.pxBounds(self.glRange(), w, h);
            const kx = w / (zr.maxX - zr.minX);
            const ky = h / (zr.maxY - zr.minY);
            return {x: (x) => (x - zr.minX) * kx, y: (y) => h - (y - zr.minY) * ky,
                    dataX: (px) => zr.minX + px / kx, dataY: (py) => zr.minY + (h - py) / ky, kx, ky};
        }
        const t = self.port.pxTransform;
        if (!t)
            return null;
        return {x: (x) => (x - t.minX) * t.xMult + t.border + t.xOffset,
                y: (y) => t.height - t.yOffset - (y - t.minY) * t.yMult + t.border,
                dataX: (px) => t.minX + (px - t.border - t.xOffset) / t.xMult,
                dataY: (py) => t.minY + (t.height - t.yOffset + t.border - py) / t.yMult,
                kx: t.xMult, ky: t.yMult};
    }

    function outlinesWanted() {
        /* true if the layout has cell outlines and the cells are big enough on the screen to draw them. For tiled
         * outlines, also not too many tiles may be in view. */
        const info = self.coords.coordInfo ? self.coords.coordInfo.outlines : undefined;
        if (!info || self.showOutlines===false)
            return false;
        const t = dataToPx();
        if (t===null || info.radius * Math.min(t.kx, t.ky) < gOutlineMinRadius)
            return false;
        if (info.tiled) {
            const index = outlineIndex();
            if (index===null || visibleOutlineTiles(index, t).length > gOutlineMaxTiles)
                return false;
        }
        if (!self.usesWebGL() && self.coords.px) {
            // canvas-2D draws each outline as a path: too slow with many cells in view
            const px = self.coords.px;
            let inView = 0;
            for (let i = 0; i < px.length; i += 2)
                if (!(px[i]===HIDCOORD && px[i+1]===HIDCOORD) && ++inView > gOutlineMaxCells2d)
                    return false;
        }
        return true;
    }

    function outlineRadiusPx() {
        /* the mean cell radius in pixels at the current zoom */
        const t = dataToPx();
        return t===null ? 0 : self.coords.coordInfo.outlines.radius * Math.min(t.kx, t.ky);
    }

    function outlineIndex() {
        /* return the tile index of the current layout's tiled outlines, or null if it is still loading */
        const coords = self.coords;
        const coordInfo = coords.coordInfo;
        if (coords.outlineIndex && coords.outlineIndex.coordInfo===coordInfo)
            return coords.outlineIndex.index;
        if (self.onNeedOutlineIndex && coords.outlineIndexLoading!==coordInfo) {
            coords.outlineIndexLoading = coordInfo;
            self.onNeedOutlineIndex(coordInfo, function(index) {
                if (self.coords.coordInfo!==coordInfo)
                    return;
                self.coords.outlineIndex = {coordInfo, index};
                scheduleOutlineDraw();
            });
        }
        return null;
    }

    function visibleOutlineTiles(index, t) {
        /* return the indexes of the tiles that are not empty and can have cells in view. A cell is in the tile of
         * its center, so the view is made larger by the farthest a cell reaches from its center. */
        const w = self.canvas.width;
        const h = self.canvas.height;
        const m = index.maxOffset;
        const x0 = Math.min(t.dataX(0), t.dataX(w)) - m, x1 = Math.max(t.dataX(0), t.dataX(w)) + m;
        const y0 = Math.min(t.dataY(0), t.dataY(h)) - m, y1 = Math.max(t.dataY(0), t.dataY(h)) + m;
        const c0 = Math.max(0, Math.floor((x0 - index.minX) / index.tileSize));
        const c1 = Math.min(index.cols-1, Math.floor((x1 - index.minX) / index.tileSize));
        const r0 = Math.max(0, Math.floor((y0 - index.minY) / index.tileSize));
        const r1 = Math.min(index.rows-1, Math.floor((y1 - index.minY) / index.tileSize));
        const res = [];
        for (let r = r0; r <= r1; r++)
            for (let c = c0; c <= c1; c++)
                if (index.tiles[r*index.cols+c][1] > 0)
                    res.push(r*index.cols+c);
        return res;
    }

    function outlineSets() {
        /* return {sets, complete}: the outline sets of the current layout to draw (all in one, or the tiles in view)
         * and whether all of them are loaded. Loads the missing ones, see addOutlineSet(). */
        const coords = self.coords;
        const coordInfo = coords.coordInfo;
        if (!coords.outlines || coords.outlines.coordInfo!==coordInfo)
            coords.outlines = {coordInfo, sets: new Map(), loading: new Set()}; // key: tile index, or "all"
        const o = coords.outlines;
        if (!coordInfo.outlines.tiled) {
            if (o.sets.has("all"))
                return {sets: [o.sets.get("all")], complete: true};
            if (!o.loading.has("all") && self.onNeedOutlines) {
                o.loading.add("all");
                self.onNeedOutlines(coordInfo, function(set) { addOutlineSet(coordInfo, "all", set); });
            }
            return {sets: [], complete: false};
        }
        const index = outlineIndex();
        if (index===null)
            return {sets: [], complete: false};
        const wanted = visibleOutlineTiles(index, dataToPx());
        const sets = [];
        const missing = [];
        for (const tileIdx of wanted) {
            const set = o.sets.get(tileIdx);
            if (set)
                sets.push(set);
            else if (!o.loading.has(tileIdx))
                missing.push(tileIdx);
        }
        if (missing.length!==0 && self.onNeedOutlineTiles) {
            for (const tileIdx of missing)
                o.loading.add(tileIdx);
            self.onNeedOutlineTiles(coordInfo, index, missing, function(tileIdx, set) { addOutlineSet(coordInfo, tileIdx, set); });
        }
        return {sets, complete: sets.length===wanted.length};
    }

    function addOutlineSet(coordInfo, key, set) {
        /* add a loaded outline set of layout coordInfo and redraw. The steps are added up to points in data
         * coordinates once, they are kept on the set, which the panels share. */
        const coords = self.coords;
        if (coords.coordInfo!==coordInfo || !coords.outlines || coords.outlines.coordInfo!==coordInfo)
            return; // the layout was changed while it was loading
        if (!set.verts) {
            const orig = coords.origAll || coords.orig; // origAll: before cells were hidden, canvas-2D only
            const verts = new Float32Array(2*set.total);
            for (let j = 0; j < set.counts.length; j++) {
                const cell = set.cells ? set.cells[j] : j;
                const x = orig[2*cell];
                const y = orig[2*cell+1];
                let k = 2*set.starts[j];
                let ix = 0;
                let iy = 0;
                for (let p = 0; p < set.counts[j]; p++, k += 2) {
                    ix += set.steps[k];
                    iy += set.steps[k+1];
                    verts[k] = x + ix*set.scale;
                    verts[k+1] = y + iy*set.scale;
                }
            }
            set.verts = verts;
        }
        coords.outlines.sets.set(key, set);
        coords.outlines.loading.delete(key);
        scheduleOutlineDraw();
    }

    function scheduleOutlineDraw() {
        /* redraw at the next frame: tiles arrive one after the other, they should not each draw everything */
        if (!self.outlineDrawFrame)
            self.outlineDrawFrame = requestAnimationFrame(function() {
                self.outlineDrawFrame = null;
                self.drawDots();
            });
    }

    function drawOutlineSets(sets) {
        /* draw the outlines of the sets with WebGL or onto the canvas, returns the number of cells drawn */
        return self.usesWebGL() ? drawOutlinesWebGL(sets) : drawOutlines(self.ctx, sets);
    }

    this.setShowOutlines = function(show) {
        /* switch drawing the cell outlines on or off, on all panels */
        for (const plot of (self.group ? self.group.plots : [self])) {
            plot.showOutlines = show;
            plot.drawDots();
        }
    };

    function updateOutlineHint(outlinesShown) {
        /* tell the user in the status line that the layout has outlines, when they are not drawn because the
         * cells are too small on the screen */
        const show = !outlinesShown && self.showOutlines!==false && self.coords.coordInfo && self.coords.coordInfo.outlines!==undefined;
        if (!self.outlineHintEl) {
            if (!show)
                return;
            self.outlineHintEl = document.createElement("span");
            self.outlineHintEl.id = "mpOutlineHint";
            self.outlineHintEl.style.marginLeft = "12px";
            self.outlineHintEl.style.fontStyle = "italic";
            self.outlineHintEl.textContent = "Zoom in to see cell outlines";
        }
        if (show && !self.statusLine.contains(self.outlineHintEl))
            self.statusLine.insertBefore(self.outlineHintEl, self.statusLine.querySelector('#tpCellCount'));
        self.outlineHintEl.style.display = show ? "" : "none";
    }

    const OUTLINE_VERTEX_SRC = `
        precision highp float;
        attribute vec2 a_Pos;    // data coordinates
        attribute vec4 a_Col;    // rgb and in a: 0 = hidden, 1 = normal, 2 = selected, in 1/255 units
        uniform mat4 u_Projection;
        uniform vec4 u_ToGl;     // data -> clip space before the zoom: x*u_ToGl.x+u_ToGl.z, y*u_ToGl.y+u_ToGl.w
        varying vec4 v_Col;
        void main() {
            vec4 pos = vec4(a_Pos.x*u_ToGl.x + u_ToGl.z, a_Pos.y*u_ToGl.y + u_ToGl.w, 0.0, 1.0);
            gl_Position = pos * u_Projection; // same convention as the dots
            v_Col = a_Col;
        }`;

    const OUTLINE_FRAGMENT_SRC = `
        precision mediump float;
        uniform float u_Alpha;
        uniform float u_Edge;      // 0 = fill, 1 = edges
        uniform vec3 u_EdgeCol;
        varying vec4 v_Col;
        void main() {
            float state = floor(v_Col.a * 255.0 + 0.5);
            if (state < 0.5)
                discard; // hidden cell
            vec3 col = v_Col.rgb;
            float alpha = u_Alpha;
            if (u_Edge > 0.5) {
                col = u_EdgeCol;
                alpha = (state > 1.5) ? 1.0 : 0.45; // selected cells get a solid edge
            }
            // the dots canvas is inverted with CSS, like the dot shader
            gl_FragColor = vec4(vec3(1.0) - col, alpha);
        }`;

    function outlineGlProgram() {
        /* make the WebGL program for the outlines, once per WebGL context, and forget the buffers of another layout */
        const gl = self.ctx;
        const coordInfo = self.coords.coordInfo;
        if (self.outlineGl && self.outlineGl.coordInfo!==coordInfo) {
            for (const bufs of self.outlineGl.sets.values())
                deleteOutlineBuffers(bufs);
            self.outlineGl.sets = new Map();
            self.outlineGl.coordInfo = coordInfo;
        }
        if (self.outlineGl)
            return self.outlineGl;

        const compile = (src, type) => {
            const sh = gl.createShader(type);
            gl.shaderSource(sh, src);
            gl.compileShader(sh);
            if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS))
                console.error("maxPlot: outline shader: " + gl.getShaderInfoLog(sh));
            return sh;
        };
        const program = gl.createProgram();
        gl.attachShader(program, compile(OUTLINE_VERTEX_SRC, gl.VERTEX_SHADER));
        gl.attachShader(program, compile(OUTLINE_FRAGMENT_SRC, gl.FRAGMENT_SHADER));
        gl.linkProgram(program);
        if (!gl.getProgramParameter(program, gl.LINK_STATUS))
            console.error("maxPlot: outline program: " + gl.getProgramInfoLog(program));
        self.outlineGl = {program, coordInfo, sets: new Map(), // outline set -> its buffers
            aPos: gl.getAttribLocation(program, "a_Pos"), aCol: gl.getAttribLocation(program, "a_Col"),
            uProj: gl.getUniformLocation(program, "u_Projection"), uToGl: gl.getUniformLocation(program, "u_ToGl"),
            uAlpha: gl.getUniformLocation(program, "u_Alpha"), uEdge: gl.getUniformLocation(program, "u_Edge"),
            uEdgeCol: gl.getUniformLocation(program, "u_EdgeCol")};
        return self.outlineGl;
    }

    function deleteOutlineBuffers(bufs) {
        const gl = self.ctx;
        for (const buf of [bufs.posBuf, bufs.colBuf, bufs.triBuf, bufs.edgeBuf])
            gl.deleteBuffer(buf);
        gl.deleteVertexArray(bufs.vao);
    }

    function outlineGlBuffers(g, set) {
        /* return the WebGL buffers of an outline set, made once: each has a vertex array object of its own, so
         * the attribute setup of the dots is not touched */
        let bufs = g.sets.get(set);
        if (bufs)
            return bufs;
        const gl = self.ctx;
        triangulateOutlines(set);
        const vao = gl.createVertexArray();
        gl.bindVertexArray(vao);
        const posBuf = gl.createBuffer();
        gl.bindBuffer(gl.ARRAY_BUFFER, posBuf);
        gl.bufferData(gl.ARRAY_BUFFER, set.verts, gl.STATIC_DRAW);
        gl.enableVertexAttribArray(g.aPos);
        gl.vertexAttribPointer(g.aPos, 2, gl.FLOAT, false, 0, 0);
        const colBuf = gl.createBuffer();
        gl.bindBuffer(gl.ARRAY_BUFFER, colBuf);
        gl.enableVertexAttribArray(g.aCol);
        gl.vertexAttribPointer(g.aCol, 4, gl.UNSIGNED_BYTE, true, 0, 0);
        const triBuf = gl.createBuffer();
        gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, triBuf);
        gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, set.tris, gl.STATIC_DRAW);
        const edgeBuf = gl.createBuffer();
        gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, edgeBuf);
        gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, set.edges, gl.STATIC_DRAW);
        gl.bindVertexArray(null);
        bufs = {vao, posBuf, colBuf, triBuf, edgeBuf, colors: new Uint8Array(4*set.total)};
        g.sets.set(set, bufs);
        return bufs;
    }

    function drawOutlinesWebGL(sets) {
        /* draw cell outlines with WebGL onto the dots canvas, filled with the cell colors. The colors are set for
         * every draw, from the palette, selection, legend highlight and hidden cells, like the dots.
         * Returns the number of cells drawn. */
        const gl = self.ctx;
        const g = outlineGlProgram();

        const pal = self.col.pal;
        const rgb = pal.map((hex) => [parseInt(hex.substr(0,2), 16), parseInt(hex.substr(2,2), 16), parseInt(hex.substr(4,2), 16)]);
        const grey = self.isLight() ? [208, 208, 208] : [85, 85, 85];
        const colArr = self.col.arr;
        const selCells = self.selCells;
        const anySel = selCells.size > 0;
        const fatIdx = self.fatIdx;
        const hidden = self.coords.hidden;
        const drawEdges = outlineRadiusPx() >= gOutlineEdgeRadius;

        const gr = self.glRange();
        const sx = 2 / (gr.maxX - gr.minX);
        const sy = 2 / (gr.maxY - gr.minY);
        gl.useProgram(g.program);
        gl.uniformMatrix4fv(g.uProj, false, self.port.projection.elements);
        gl.uniform4f(g.uToGl, sx, sy, -1 - gr.minX*sx, -1 - gr.minY*sy);
        gl.uniform1f(g.uAlpha, self.port.alpha);
        gl.uniform3fv(g.uEdgeCol, self.isLight() ? [0, 0, 0] : [1, 1, 1]);

        let count = 0;
        for (const set of sets) {
            const bufs = outlineGlBuffers(g, set);
            // colors: one rgba per outline point, a = state, see OUTLINE_FRAGMENT_SRC
            const cols = bufs.colors;
            for (let j = 0; j < set.counts.length; j++) {
                const n = set.counts[j];
                if (n===0)
                    continue;
                const cell = set.cells ? set.cells[j] : j;
                const isHidden = (hidden && hidden[cell]===1);
                const isSel = anySel && selCells.has(cell);
                let c = rgb[colArr[cell]];
                if ((fatIdx!==null && colArr[cell]!==fatIdx) || (anySel && !isSel))
                    c = grey;
                const state = isHidden ? 0 : (isSel ? 2 : 1);
                if (!isHidden)
                    count++;
                for (let k = 4*set.starts[j], end = k + 4*n; k < end; k += 4) {
                    cols[k] = c[0]; cols[k+1] = c[1]; cols[k+2] = c[2]; cols[k+3] = state;
                }
            }
            gl.bindVertexArray(bufs.vao);
            gl.bindBuffer(gl.ARRAY_BUFFER, bufs.colBuf);
            gl.bufferData(gl.ARRAY_BUFFER, cols, gl.DYNAMIC_DRAW);
            gl.uniform1f(g.uEdge, 0);
            gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, bufs.triBuf);
            gl.drawElements(gl.TRIANGLES, set.tris.length, gl.UNSIGNED_INT, 0);
            if (drawEdges) {
                gl.uniform1f(g.uEdge, 1);
                gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, bufs.edgeBuf);
                gl.drawElements(gl.LINES, set.edges.length, gl.UNSIGNED_INT, 0);
            }
        }
        gl.bindVertexArray(null);
        gl.useProgram(self.program); // the dot code expects its program to be the current one
        return count;
    }

    function outlineCellsAt(x, y, sets) {
        /* return the cell whose outline contains the pixel x,y, as a list with one cell ID, or null */
        const t = dataToPx();
        const dx = t.dataX(x);
        const dy = t.dataY(y);
        const orig = self.coords.orig;
        const hidden = self.usesWebGL() ? self.coords.hidden : null;
        const maxDist = 3 * self.coords.coordInfo.outlines.radius; // only test cells whose center is near
        for (const set of sets) {
            for (let j = 0; j < set.counts.length; j++) {
                const n = set.counts[j];
                const cell = set.cells ? set.cells[j] : j;
                if (n < 3 || Math.abs(orig[2*cell]-dx) > maxDist || Math.abs(orig[2*cell+1]-dy) > maxDist)
                    continue;
                if (hidden && hidden[cell]===1)
                    continue;
                // even-odd rule
                let inside = false;
                const k0 = 2*set.starts[j];
                for (let p = 0, l = n-1; p < n; l = p++) {
                    const xp = set.verts[k0+2*p], yp = set.verts[k0+2*p+1];
                    const xl = set.verts[k0+2*l], yl = set.verts[k0+2*l+1];
                    if (((yp > dy) !== (yl > dy)) && (dx < (xl - xp) * (dy - yp) / (yl - yp) + xp))
                        inside = !inside;
                }
                if (inside)
                    return [cell];
            }
        }
        return null;
    }

    function drawOutlines(ctx, sets) {
        /* canvas-2D: draw the cell outlines, filled with the cell colors. Returns the number of cells drawn. The
         * selection and the legend highlight look like they do with the dots: the other cells are grey. */
        const t = dataToPx();
        const w = self.canvas.width;
        const h = self.canvas.height;
        const orig = self.coords.orig; // in canvas-2D, hidden cells are HIDCOORD here
        const pal = self.col.pal;
        const colArr = self.col.arr;
        const selCells = self.selCells;
        const anySel = selCells.size > 0;
        const fatIdx = self.fatIdx;
        const greyCol = self.isLight() ? "D0D0D0" : "555555";
        const margin = 3 * self.coords.coordInfo.outlines.radius * Math.max(t.kx, t.ky);

        // Cells are collected into paths, one list per color, so the fill color changes only once per color.
        // A path holds at most gOutlinesPerPath cells: filling a path with many thousand shapes is very slow.
        const fillPaths = new Map(); // color -> list of [Path2D, cellCount]
        const edgePaths = [[new Path2D(), 0]];
        const selPaths = [[new Path2D(), 0]];
        function pathFor(list) {
            let last = list[list.length-1];
            if (last[1] >= gOutlinesPerPath) {
                last = [new Path2D(), 0];
                list.push(last);
            }
            last[1]++;
            return last[0];
        }
        let count = 0;
        for (const set of sets) {
            for (let j = 0; j < set.counts.length; j++) {
                const n = set.counts[j];
                if (n < 3)
                    continue;
                const cell = set.cells ? set.cells[j] : j;
                const x = orig[2*cell];
                const y = orig[2*cell+1];
                if (x===HIDCOORD && y===HIDCOORD)
                    continue;
                const cx = t.x(x);
                const cy = t.y(y);
                if (cx < -margin || cx > w+margin || cy < -margin || cy > h+margin)
                    continue;

                const isSel = anySel && selCells.has(cell);
                let col = pal[colArr[cell]];
                if ((fatIdx!==null && colArr[cell]!==fatIdx) || (anySel && !isSel))
                    col = greyCol;
                let colPaths = fillPaths.get(col);
                if (!colPaths) {
                    colPaths = [[new Path2D(), 0]];
                    fillPaths.set(col, colPaths);
                }
                const fillPath = pathFor(colPaths);
                const edge = pathFor(isSel ? selPaths : edgePaths);
                let k = 2*set.starts[j];
                for (let p = 0; p < n; p++, k += 2) {
                    const px = t.x(set.verts[k]);
                    const py = t.y(set.verts[k+1]);
                    if (p===0) {
                        fillPath.moveTo(px, py);
                        edge.moveTo(px, py);
                    } else {
                        fillPath.lineTo(px, py);
                        edge.lineTo(px, py);
                    }
                }
                fillPath.closePath();
                edge.closePath();
                count++;
            }
        }

        ctx.save();
        ctx.globalAlpha = self.port.alpha; // follows the transparency slider, like the dots
        for (const [col, colPaths] of fillPaths) {
            ctx.fillStyle = "#"+col;
            for (const [path] of colPaths)
                ctx.fill(path);
        }
        ctx.globalAlpha = 1.0;
        ctx.lineWidth = 1;
        ctx.strokeStyle = self.isLight() ? "rgba(0,0,0,0.45)" : "rgba(255,255,255,0.45)";
        if (outlineRadiusPx() >= gOutlineEdgeRadius)
            for (const [path] of edgePaths)
                ctx.stroke(path);
        if (anySel) {
            ctx.lineWidth = 2;
            ctx.strokeStyle = self.isLight() ? "black" : "white";
            for (const [path] of selPaths)
                ctx.stroke(path);
        }
        ctx.restore();
        return count;
    }

    this.setAxes = function(axes) {
        /* draw an x and a y axis over the dots. axes is an object with .xLabel, .yLabel and .margins
         * ({left, right, top, bottom} in pixels, the space the data was padded with), optionally .xLabelPos (see
         * drawAxes), or null for no axes */
        self.axes = axes;
    };

    function niceTicks(min, max, maxCount) {
        /* return at most about maxCount round numbers between min and max */
        const span = max - min;
        if (!(span > 0))
            return [min];
        const rough = span / maxCount;
        const mag = Math.pow(10, Math.floor(Math.log10(rough)));
        let step = mag;
        for (const mult of [1, 2, 5, 10])
            if (mult * mag >= rough) { step = mult * mag; break; }
        const ticks = [];
        for (let t = Math.ceil(min / step) * step; t <= max + step * 1e-9; t += step)
            ticks.push(Math.abs(t) < step * 1e-9 ? 0 : t);
        return ticks;
    }

    function tickLabel(t) {
        /* a tick value as short text, e.g. 0.5, 1200, 1.5e+6 */
        if (t!==0 && (Math.abs(t) >= 1e6 || Math.abs(t) < 1e-3))
            return t.toExponential(1);
        return String(Number(t.toPrecision(6)));
    }

    this.drawAxes = function() {
        /* draw the axes from setAxes() with tick labels for the current zoom range. In WebGL mode, they go onto the
         * label canvas, so they are also in the PNG export. */
        const ctx = self.usesWebGL() ? self.labelCtx : self.ctx;
        const w = self.canvas.width;
        const h = self.canvas.height;
        const zr = self.usesWebGL() ? self.port.projection.pxBounds(self.glRange(), w, h) : self.port.zoomRange;
        // the same mapping as scaleLabels()
        const border = self.port.radius;
        const xMult = (w - 2*border) / (zr.maxX - zr.minX);
        const yMult = (h - 2*border) / (zr.maxY - zr.minY);
        const toPxX = (x) => (x - zr.minX) * xMult + border;
        const toPxY = (y) => h - border - (y - zr.minY) * yMult;
        const toDataX = (px) => zr.minX + (px - border) / xMult;
        const toDataY = (py) => zr.minY + (h - border - py) / yMult;

        const m = self.axes.margins;
        const left = m.left, right = w - m.right, top = m.top, bottom = h - m.bottom;
        if (right - left < 20 || bottom - top < 20)
            return;
        const fg = self.isLight() ? "#333" : "#ddd";

        ctx.save();
        ctx.strokeStyle = fg;
        ctx.fillStyle = fg;
        ctx.lineWidth = 1;
        ctx.font = "12px sans-serif";

        ctx.beginPath();
        ctx.moveTo(left + 0.5, top);
        ctx.lineTo(left + 0.5, bottom + 0.5);
        ctx.lineTo(right, bottom + 0.5);
        ctx.stroke();

        ctx.textAlign = "center";
        ctx.textBaseline = "top";
        for (const t of niceTicks(toDataX(left), toDataX(right), Math.max(2, Math.floor((right-left) / 80)))) {
            const px = Math.round(toPxX(t)) + 0.5;
            if (px < left || px > right)
                continue;
            ctx.beginPath(); ctx.moveTo(px, bottom); ctx.lineTo(px, bottom + 5); ctx.stroke();
            ctx.fillText(tickLabel(t), px, bottom + 7);
        }

        ctx.textAlign = "right";
        ctx.textBaseline = "middle";
        for (const t of niceTicks(toDataY(bottom), toDataY(top), Math.max(2, Math.floor((bottom-top) / 50)))) {
            const py = Math.round(toPxY(t)) + 0.5;
            if (py < top || py > bottom)
                continue;
            ctx.beginPath(); ctx.moveTo(left - 5, py); ctx.lineTo(left, py); ctx.stroke();
            ctx.fillText(tickLabel(t), left - 7, py);
        }

        ctx.font = "bold 13px sans-serif";
        ctx.textAlign = "center";
        ctx.textBaseline = "bottom";
        // the axis name at the bottom, centered under the axis. axes.xLabelPos {bottom, right} (pixels from the
        // canvas edges) moves it, e.g. to the left of a control at the bottom right
        let xLabelX = (left + right) / 2, xLabelY = h - 4;
        if (self.axes.xLabelPos) {
            xLabelX = (left + Math.min(right, w - self.axes.xLabelPos.right)) / 2;
            xLabelY = h - self.axes.xLabelPos.bottom;
        }
        ctx.fillText(self.axes.xLabel, xLabelX, xLabelY);
        ctx.translate(14, (top + bottom) / 2);
        ctx.rotate(-Math.PI / 2);
        ctx.textBaseline = "middle";
        ctx.fillText(self.axes.yLabel, 0, 0);
        ctx.restore();
    };

    this.getSvgText = function() {
        /* close and return the accumulated svg lines and clear the svg line buffer */
        var svgLines = self.svgLines;
        svgLines.push("</svg>\n");
        self.svgLines = null;
        return svgLines;
    }

    this.drawLabels = function() {
        /* draw only the labels */
        if (self.doDrawLabels && self.plotLabels && self.plotLabels.length > 0) {
            const pxLabels = scaleLabels(
                self.plotLabels,
                self.usesWebGL() ? self.port.projection.pxBounds(self.glRange(), self.canvas.width, self.canvas.height) : self.port.zoomRange,
                self.port.radius,
                self.canvas.width,
                self.canvas.height
            );
            // redraws without a change of view (e.g. on mouse hover) reuse the last spread positions,
            // so the labels do not jump around
            const spreadKey = JSON.stringify(pxLabels) + "|" + self.canvas.height;
            if (spreadKey !== self.labelSpreadKey) {
                spreadLabels(self.usesWebGL() ? this.labelCtx : self.ctx, pxLabels, self.canvas.height);
                self.labelSpreadKey = spreadKey;
                self.labelSpreadPx = pxLabels;
            }
            self.plotPxLabels = self.labelSpreadPx;
            self.plotLabelBbox = drawLabels(
                self.usesWebGL() ? this.labelCtx : self.ctx,
                self.plotPxLabels,
                self.canvas.width,
                self.canvas.height,
                self.port.zoomFact,
                undefined,
                self.hoverLabelIdx
            );
        }

        // draw annotations - look like labels, but cannot be clicked
        self.coords.pxAnnots = scaleLabels(
            self.coords.coordInfo.annots,
            self.usesWebGL() ? self.port.projection.pxBounds(self.glRange(), self.canvas.width, self.canvas.height) : self.port.zoomRange,
            self.port.radius,
            self.canvas.width,
            self.canvas.height
        );
        drawLabels(self.usesWebGL() ? this.labelCtx : self.ctx, self.coords.pxAnnots, self.canvas.width, self.canvas.height, self.port.zoomFact, true);
    };

    this.cellsAtPixel = function(x, y) {
        /* return the Ids of all cells at a particular pixel */
        var res = [];
        var pxCoords = self.coords.px;
        for (var i = 0; i < pxCoords.length/2; i++) {
            var cellX = pxCoords[i*2];
            var cellY = pxCoords[i*2+1];
            if (cellX===x || cellY===y)
                res.push(i);
        }
        return res;
    };

    this.cellsInRect = function(x1, y1, x2, y2) {
        /* return the Ids of all cells within certain pixel boundaries */
        var res = [];
        var pxCoords = self.coords.px;
        for (var i = 0; i < pxCoords.length/2; i++) {
            var cellX = pxCoords[i*2];
            var cellY = pxCoords[i*2+1];
            if ((cellX >= x1) && (cellX <= x2) && (cellY >= y1) && (cellY <= y2))
                res.push(i);
        }
        return res;
    };

    this.resetAlpha = function() {
       self.port.alphaMult = 1.0;
       $('#mpAlphaSlider').slider({value:4});
       self.calcRadius();
    };

    this.resetRadius = function() {
       self.port.radiusMult = 1.0;
       $('#mpRadiusSlider').slider({value:4});
       self.calcRadius();
    };

    this.setRadiusAlpha = function(radius, alpha) {
       self.port.radiusMult = radius;
       self.port.alphaMult = alpha;
       self.calcRadius();
    };

    this.zoom100 = function() {
       /* zoom to 100% and redraw */
       if(self.usesWebGL()) {
            self.port.projection.reset();
        } else {
            copyObj(self.port.initZoom, self.port.zoomRange);
            self.scaleData();
        }

        self.resetAlpha();
        self.resetRadius();

        // Sync the other panels (split screen).
        if (self.group && self.group.active===self) {
            for (const child of self.otherPlots()) {
                if (self.usesWebGL()) {
                    // Spatial datasets give the child its own projection — reset it too.
                    if (child.port.projection !== self.port.projection)
                        child.port.projection.reset();
                    child.port.alphaMult  = 1.0;
                    child.port.radiusMult = 1.0;
                    child.calcRadius();
                } else {
                    // Canvas-2D: reset child zoomRange and recompute its background/coord scaling.
                    // Use the child's own initZoom, not the parent's — in split-screen datasets
                    // the two panels can have different coordinate systems (e.g. UMAP vs Spatial).
                    copyObj(child.port.initZoom, child.port.zoomRange);
                    child.scaleData();
                }
            }
        }
    };

    this.zoomToTest = function(x1, y1, x2, y2) {
       self.port.zoomRange = {"minX":x1, "minY":y1, "maxX":x2, "maxY":y2};
       self.scaleData();
    }

    this.zoomTo = function(x1, y1, x2, y2) {
        /* zoom to rectangle defined by two pixel points */
        // make sure that x1<x2 and y1<y2 - can happen if mouse movement was upwards
        debug("Zooming to pixels: ", x1, y1, x2, y2);
        var pxMinX = Math.min(x1, x2);
        var pxMaxX = Math.max(x1, x2);

        var pxMinY = Math.min(y1, y2);
        var pxMaxY = Math.max(y1, y2);

        // This is calculated differently depending on if we're using a WebGL canvas
        if(self.usesWebGL()) {
            // Convert the pixel coordinates to clip space
            const glMinX = pxMinX / self.canvas.width * 2 - 1;
            const glMaxX = pxMaxX / self.canvas.width * 2 - 1;
            const glMinY = pxMinY / self.canvas.height * 2 - 1;
            const glMaxY = pxMaxY / self.canvas.height * 2 - 1;

            // Fetch the projection matrix
            /** @type {Matrix4} */
            let p = self.port.projection;

            // Set the new bounds
            p.setBounds(glMinX, glMaxX, glMaxY, glMinY);

            // Recalculate radius
            this.calcRadius();
            if (self.group && self.group.active===self)
                for (const child of self.otherPlots())
                    if (child.port.projection !== p)
                        child.calcRadius();
            self.syncChildProjection();

            // Redraw
            this.drawDots();
        } else {
            var zoomRange = self.port.zoomRange;
            // window size in data coordinates
            var spanX = zoomRange.maxX - zoomRange.minX;
            var spanY = zoomRange.maxY - zoomRange.minY;

            // multiplier to convert from pixels to data coordinates
            var xMult = spanX / self.canvas.width; // multiplier dataRange/pixel
            var yMult = spanY / self.canvas.height;

            var oldMinX = zoomRange.minX;
            var oldMinY = zoomRange.minY;

            zoomRange.minX = oldMinX + (pxMinX * xMult);
            zoomRange.minY = oldMinY + (pxMinY * yMult);

            zoomRange.maxX = oldMinX + (pxMaxX * xMult);
            zoomRange.maxY = oldMinY + (pxMaxY * yMult);

            self.port.zoomRange = zoomRange;
            debug("Marquee zoom window: "+JSON.stringify(self.port.zoomRange));

            self.scaleData();
        }
    };

    this.zoomBy = function(zoomFact, xPx, yPx) {
    /* zoom centered around xPx,yPx by a given factor. Returns new zoom range.
     * zoomFact = 1.2 means zoom +20%
     * zoomFact = 0.8 means zoom -20%
     * */

        // This is calculated differently depending on if the draw program uses WebGL
        if(self.usesWebGL()) {
            // Calculate where xPx and yPx exist relative to the canvas
            const x = (xPx !== undefined && xPx !== null) ? xPx / self.canvas.width * 2 - 1 : 0;
            const y = (yPx !== undefined && yPx !== null) ? -(yPx / self.canvas.height * 2 - 1) : 0;

            // Scale the matrix accordingly
            self.port.projection.scale(zoomFact, x, y);

            // Resize the radius accordingly
            this.calcRadius();
            self.syncChildProjection();
        } else {
            var zr = self.port.zoomRange;
            var iz = self.port.initZoom;

            var xRange = Math.abs(zr.maxX-zr.minX);
            var yRange = Math.abs(zr.maxY-zr.minY);

            var minWeightX = 0.5; // how zooming should be distributed between min/max
            var minWeightY = 0.5;
            if (xPx!==undefined) {
                minWeightX = (xPx/self.width);
                minWeightY = (yPx/self.canvas.height);
            }
            var scale = (1.0-zoomFact);

            var newRange = {};
            newRange.minX = zr.minX - (xRange*scale*minWeightX);
            newRange.maxX = zr.maxX + (xRange*scale*(1-minWeightX));

            // inversed, because we flip the Y axis (flipY)
            newRange.minY = zr.minY - (yRange*scale*(1-minWeightY));
            newRange.maxY = zr.maxY + (yRange*scale*(minWeightY));

            // extreme zoom factors don't make sense, at some point we reach
            // the limit of the floating point numbers
            var newZoom = ((iz.maxX-iz.minX)/(newRange.maxX-newRange.minX));
            if (newZoom < 0.01 || newZoom > 1500)
                return zr;

            debug("x min max "+zr.minX+" "+zr.maxX);
            debug("y min max "+zr.minY+" "+zr.maxY);

            self.port.zoomRange = newRange;

            self.scaleData();
        }

        // a special case for connected plots that are not sharing our pixel coordinates
        if (self.group && self.group.active===self) {
            for (const child of self.syncPlots()) {
                if (self.usesWebGL()) {
                    child.calcRadius();
                } else {
                    child.zoomBy(zoomFact, xPx, yPx);
                }
            }
        }

        return self.usesWebGL() ? self.port.projection : newRange;
    };

    this.movePerc = function(xDiffFrac, yDiffFrac) {
        /* move a certain percentage of current view. xDiff/yDiff are floats, e.g. 0.1 is 10% up */
        var zr = self.port.zoomRange;
        var xRange = Math.abs(zr.maxX-zr.minX);
        var yRange = Math.abs(zr.maxY-zr.minY);

        var xDiffAbs = xRange*xDiffFrac;
        var yDiffAbs = yRange*yDiffFrac;

        var newRange = {};
        newRange.minX = zr.minX + xDiffAbs;
        newRange.maxX = zr.maxX + xDiffAbs;
        newRange.minY = zr.minY + yDiffAbs;
        newRange.maxY = zr.maxY + yDiffAbs;

        copyObj(newRange, self.port.zoomRange);
        self.scaleData();
    };

    this.panStart = function() {
       /* called when starting a panning sequence, makes a snapshop of the current image. Not used with WebGL modes */
       if(!self.usesWebGL()) {
            self.panCopy = document.createElement('canvas'); // not added to DOM, will be gc'ed
            self.panCopy.width = self.canvas.width;
            self.panCopy.height = self.canvas.height;
            var destCtx = self.panCopy.getContext("2d", { alpha: true });
            destCtx.drawImage(self.canvas, 0, 0);
       }
    }

    this.panBy = function(xDiff, yDiff) {
        /* pan current image by x/y pixels */
        debug('panning by '+xDiff+' '+yDiff);

        if(self.usesWebGL()) {
            // Scale distance relative to canvas
            const x = 2 * xDiff / self.canvas.width;
            const y = 2 * yDiff / self.canvas.height;

            // Translate the projection matrix
            self.port.projection.translate(-x, y);
            self.syncChildProjection();

            self.drawDots();
        } else {
            //var srcCtx = self.panCopy.getContext("2d", { alpha: false });
            clearCanvas(self.ctx, self.canvas.width, self.canvas.height);
            self.ctx.drawImage(self.panCopy, -xDiff, -yDiff);
        }

        // keep these for panEnd
        self.panDiffX = xDiff;
        self.panDiffY = yDiff;
    }

    this.panEnd = function() {
        /* end a sequence of panBy calls, called when the mouse is released. Not used with WebGL modes */
        if(!self.usesWebGL()) {
            self.moveBy(self.panDiffX, -self.panDiffY); // -1 because of flipY
            self.panCopy = null;
            self.panDiffX = null;
            self.panDiffY = null;
        }
    }

    // BEGIN SELECTION METHODS (could be an object?)

    this.selectClear = function(skipNotify) {
        /* clear selection */
        self.selCells.clear();
        setStatus("");

        if(self.usesWebGL()) {
            this._bindSelected();
        }

        if (self.onSelChange!==null && skipNotify!==true)
            self.onSelChange(self.selCells);
    };

    this.selectSet = function(cellIds) {
        /* set selection to an array of integer cellIds */
        self.selCells.clear();
        //self.selCells.push(...cellIds); // "extend" = array spread syntax, https://davidwalsh.name/spread-operator
        let selCells = self.selCells;
        for (let i=0; i<cellIds.length; i++)
            selCells.add(cellIds[i]);
        self._selUpdate();
    };

    this.selectAdd = function(cellIdx) {
        /* add a single cell to the selection. If it already exists, remove it. */
        if(DEBUG) console.time("selectAdd");
        if (self.selCells.has(cellIdx))
            self.selCells.delete(cellIdx);
        else
            self.selCells.add(cellIdx);
        if(DEBUG) console.time("selectAdd");
        self._selUpdate();
    };

    this.selectAll = function(cellIdx) {
        /* add all cells to selection */
        self.selCells.fill();
        self._selUpdate();
    };

    this.selectVisible = function() {
        /* add all visible cells to selection */
        var selCells = self.selCells;
        const coords = self.usesWebGL() ? self.coords.gl : self.coords.px;
        for (var i = 0; i < self.getCount(); i++) {
            var x = coords[2*i];
            var y = coords[2*i+1];
            if (isHidden(x, y, i))
                continue;
            selCells.add(i);
        }
        self.selCells = selCells;
        self._selUpdate();
    }

    this.selectByColor = function(colIdx) {
        /* add all cells with a given color to the selection */
        var colArr = self.col.arr;
        var selCells = self.selCells;
        var cnt = 0;
        for (var i = 0; i < colArr.length; i++) {
            if (colArr[i]===colIdx) {
                selCells.add(i);
                cnt++;
            }
        }
        self.selCells = selCells;
        debug(cnt + " cells appended to selection, by color");
        self._selUpdate();
    };

    this.unselectByColor = function(colIdx) {
        /* remove all cells with a given color from the selection */
        var colArr = self.col.arr;
        var selCells = self.selCells;
        var cnt = 0;
        for (var i = 0; i < colArr.length; i++) {
            if (colArr[i]===colIdx) {
                selCells.delete(i);
                cnt++;
            }
        }

        self.selCells = selCells;
        debug(cnt + " cells removed from selection, by color");
        self._selUpdate();
    };

    this.setByColors = function(selColIdxs, unselColIdxs) {
        /* in one pass over all cells, select the cells with a color in selColIdxs and unselect
         * those with a color in unselColIdxs. Cells with other colors keep their state.
         * Much faster than calling selectByColor() for each color: the selection is only
         * updated and reported once. */
        const colArr = self.col.arr;
        let maxIdx = 0;
        for (const c of selColIdxs.concat(unselColIdxs))
            maxIdx = Math.max(maxIdx, c);
        // per color: 1 = select, 0 = unselect, -1 = leave as it is
        const action = new Int8Array(maxIdx+1).fill(-1);
        for (const c of selColIdxs)
            action[c] = 1;
        for (const c of unselColIdxs)
            action[c] = 0;

        const flags = self.selCells.flags;
        const n = Math.min(colArr.length, flags.length);
        for (let i = 0; i < n; i++) {
            const col = colArr[i];
            if (col > maxIdx)
                continue;
            const a = action[col];
            if (a !== -1)
                flags[i] = a;
        }
        self.selCells.recount();
        self._selUpdate();
    };

    this.selectByIndices = function(indices) {
        /* replace current selection with the given array of cell indices */
        self.selectSet(indices);
    };

    this.clearSelection = function() {
        /* clear all selected cells */
        self.selCells.clear();
        self._selUpdate();
    };

    this.selectInRect = function(x1, y1, x2, y2) {
        /* find all cells within a rectangle and add them to the selection. */
        let minX = Math.min(x1, x2);
        let maxX = Math.max(x1, x2);

        let minY = Math.min(y1, y2);
        let maxY = Math.max(y1, y2);

        // If webGL is being used, rescale to clip space
        if(self.usesWebGL()) {
            // Invert y coordinate (makes rescaling easier)
            // Note: this does make minY ≥ maxY, but this will become moot soon
            minY = this.canvas.height - minY;
            maxY = this.canvas.height - maxY;

            // 
            const glMinX = minX / self.canvas.width * 2 - 1;
            const glMaxX = maxX / self.canvas.width * 2 - 1;
            const glMinY = maxY / self.canvas.height * 2 - 1;
            const glMaxY = minY / self.canvas.height * 2 - 1;

            [minX, minY] = this.port.projection.getCoordinates(glMinX, glMinY);
            [maxX, maxY] = this.port.projection.getCoordinates(glMaxX, glMaxY);
        }

        if(DEBUG) console.time("select");
        const coords = self.usesWebGL() ? self.coords.gl : self.coords.px;
        for (let i = 0; i < coords.length/2; i++) {
            const x = coords[2*i];
            const y = coords[2*i+1];
            if (isHidden(x, y, i))
               continue;
            if ((minX <= x) && (x <= maxX) && (minY <= y) && (y <= maxY)) {
                self.selCells.add(i);
            }

        }
        if(DEBUG) console.timeEnd("select");
        self._selUpdate();
    };

    this.selectInLasso = function(path) {
        /* select all cells whose center falls inside the polygon defined by path.
           path is an array of [x, y] canvas-pixel coordinate pairs. */
        var poly;
        if (self.usesWebGL()) {
            poly = path.map(function(pt) {
                var px = pt[0], py = pt[1];
                var flipY = self.canvas.height - py;
                var glX = px / self.canvas.width * 2 - 1;
                var glY = flipY / self.canvas.height * 2 - 1;
                return self.port.projection.getCoordinates(glX, glY);
            });
        } else {
            poly = path;
        }

        function pointInPoly(x, y) {
            var inside = false;
            for (var i = 0, j = poly.length - 1; i < poly.length; j = i++) {
                var xi = poly[i][0], yi = poly[i][1];
                var xj = poly[j][0], yj = poly[j][1];
                if (((yi > y) !== (yj > y)) && (x < (xj - xi) * (y - yi) / (yj - yi) + xi))
                    inside = !inside;
            }
            return inside;
        }

        var coords = self.usesWebGL() ? self.coords.gl : self.coords.px;
        for (var i = 0; i < coords.length / 2; i++) {
            var x = coords[2 * i];
            var y = coords[2 * i + 1];
            if (isHidden(x, y, i)) continue;
            if (pointInPoly(x, y))
                self.selCells.add(i);
        }
        self._selUpdate();
    };

    this.hasSelected = function() {
        return (self.selCells.size!==0)
    }

    this.hasAllSelected = function() {
        return (self.selCells.size===self.getCount());
    }

    this.getSelection = function() {
        /* return selected cells as a list of ints */
        return self.selCells.toArray();
    };

    this.selectInvert = function() {
        /* invert selection */
        const flags = self.selCells.flags;
        for (let i = 0; i < flags.length; i++)
            flags[i] ^= 1;
        self.selCells.size = flags.length - self.selCells.size;
        self._selUpdate();
    };

    this.selectOnlyShow = function() {
    /* the opposite of selectHide() = remove all coords that are not selected. In a grid, on all panels. */
        if (self.selCells.size===0)
            return;
        for (const plot of self.colorPlots())
            plot._onlyShowSelected();
        self._selUpdate();
    }

    this._onlyShowSelected = function() {
        /* hide the cells that are not selected on this panel */
        var selCells = self.selCells;
        if (self.coords.origAll===undefined)
            self.coords.origAll = cloneArray(self.coords.orig);
        var coords = self.coords.orig;

        if(self.usesWebGL()){
            // Add any non-selected cells to the hidden array
            /** @type {Uint8Array} */
            let hidden = this.coords.hidden;
            for (var i = 0; i < this.getCount(); i++) {
                if (!selCells.has(i)) {
                    hidden[i] = 1;
                }
            }

            // Rebind the hidden attribute
            this.bindBuffer(1, this.a_Hidden, this.coords.hidden, self.ctx.UNSIGNED_BYTE);
        } else {
            for (var i = 0; i < coords.length/2; i++) {
                if (!selCells.has(i)) {
                    coords[2*i] = HIDCOORD;
                    coords[2*i+1] = HIDCOORD;
                }
            }
        }
        self.scaleData();
    }


    this.selectHide = function() {
    /* remove all coords that are selected. In a grid, on all panels. */
        for (const plot of self.colorPlots())
            plot._hideSelected();

        // Unselect all cells
        self.selectSet([]);
        self._selUpdate();
    }

    this._hideSelected = function() {
        /* hide the selected cells on this panel */
        if (self.coords.origAll===undefined)
            self.coords.origAll = cloneArray(self.coords.orig);

        var selCells = self.selCells;
        var coords = self.coords.orig;

        if(self.usesWebGL()) {
            // Add any selected cells to the hidden array
            /** @type {Uint8Array} */
            let hidden = this.coords.hidden;
            for(const selCell of selCells.values()) {
                hidden[selCell] = 1;
            }

            // Rebind the hidden attribute
            this.bindBuffer(1, this.a_Hidden, this.coords.hidden, self.ctx.UNSIGNED_BYTE);
        } else {
            // Set all selected cells to HIDCOORD
            for (var i = 0; i < coords.length/2; i++) {
                if (selCells.has(i)) {
                    coords[2*i] = HIDCOORD;
                    coords[2*i+1] = HIDCOORD;
                }
            }

            self.scaleData();
        }
    }

    this.unhideAll = function() {
        /* undo the hide operation. In a grid, on all panels. */
        for (const plot of self.colorPlots())
            plot._unhide();
    }

    this._unhide = function() {
        /* undo the hide operation on this panel */
        if(self.usesWebGL()) {
            this.coords.hidden.set(missingCoordFlags());
            this.bindBuffer(1, this.a_Hidden, this.coords.hidden, self.ctx.UNSIGNED_BYTE);
        } else {
            if (self.coords.origAll!==undefined) {
                self.coords.orig = self.coords.origAll;
                self.coords.origAll = undefined;
            }
            self.scaleData();
        }
    }

    this.getCount = function() {
        /* return maximum number of cells in dataset, may include hidden cells, see isHidden() */
        return self.coords.orig.length / 2;
    };

    this.getLayoutCount = function() {
        /* return number of cells that have a coordinate in this layout, hidden or not. In spatial
         * datasets, a layout is often one section, with only some of the cells. */
        const orig = self.coords.origAll || self.coords.orig; // origAll: before cells were hidden, canvas-2D only
        let count = 0;
        for (let i = 0; i < orig.length/2; i++)
            if (!(orig[2*i]===HIDCOORD && orig[2*i+1]===HIDCOORD))
                count++;
        return count;
    };

    this.getVisibleCount = function() {
        /* return number of cells that are visible */
        let count = 0;
        let coords = self.usesWebGL() ? self.coords.gl : self.coords.orig;
        for (var i = 0; i < coords.length/2; i++) {
            if (!isHidden(coords[2*i], coords[2*i+1], i))
                count++;
        }
        return count;
    };

    // END SELECTION METHODS (could be an object?)

    this._selUpdate = function() {
        /* called after the selection has been updated, calls the onSelChange callback */
        setStatus(self.selCells.size + " " + self.gSampleDescription + "s selected");

        if(self.usesWebGL()) {
            this._bindSelected();
            for (const other of self.otherPlots())
                other._bindSelected();
        }

        if (self.onSelChange!==null)
            self.onSelChange(self.selCells);
    }

    this.moveBy = function(xDiff, yDiff) {
        /* update the pxCoords by a certain x/y distance and redraw */

        // convert pixel range to data scale range
        var zr = self.port.zoomRange;
        var xDiffData = xDiff * ((zr.maxX - zr.minX) / self.canvas.width);
        var yDiffData = yDiff * ((zr.maxY - zr.minY) / self.canvas.height);

        // move zoom range
        zr.minX = zr.minX + xDiffData;
        zr.maxX = zr.maxX + xDiffData;
        zr.minY = zr.minY + yDiffData;
        zr.maxY = zr.maxY + yDiffData;

        self.scaleData();

        // a special case for connected plots that are not sharing our pixel coordinates
        if (self.group && self.group.active===self)
            for (const child of self.syncPlots())
                child.moveBy(xDiff, yDiff);
    };

    this.labelAt = function(x, y) {
        /* return the index and the text of the label at position x,y or null if nothing there */
        //if(DEBUG) console.time("labelCheck");
        var clusterLabels = self.plotLabels;
        if (clusterLabels===null || clusterLabels===undefined)
            return null;
        var labelCoords = self.plotLabels;
        var boxes = self.plotLabelBbox;

        if (boxes==null) // no cluster labels
            return null;

        if (labelCoords.length!==clusterLabels.length)
            alert("internal error maxPLot.js: coordinates of labels are different from clusterLabels");

        for (var i=0; i < labelCoords.length; i++) {
            var box = boxes[i];
            if (box===null) // = outside of the screen
                continue;
            var x1 = box[0];
            var y1 = box[1];
            var x2 = box[2];
            var y2 = box[3];
            if ((x >= x1) && (x <= x2) && (y >= y1) && (y <= y2)) {
                //if(DEBUG) console.timeEnd("labelCheck");
                var labelText = clusterLabels[i][2];
                return [labelText, i];
            }
        }
        //if(DEBUG) console.timeEnd("labelCheck");
        return null;
    };

    this.lineAt = function(x, y) {
        /* check if there is a line at x,y and return its label if so or null if not */
            var pxLines = self.coords.pxLines;
            for (var i=0; i < pxLines.length; i++) {
                var line = pxLines[i];
                var x1 = line[0];
                var y1 = line[1];
                var x2 = line[2];
                var y2 = line[3];
                if (pDistance(x, y, x1, y1, x2, y2) <= 2) {
                    var lineLabel = self.coords.lineLabels[i];
                    return lineLabel;
                }
            }
            return null;
    };

    this.cellsAt = function(x, y) {
        /* check which cell's bounding boxes contain (x, y), return a list of the cell IDs, sorted by distance */
        //if(DEBUG) console.time("cellSearch");
        if (outlinesWanted()) {
            const outlineState = outlineSets();
            const cells = outlineCellsAt(x, y, outlineState.sets);
            if (cells!==null || outlineState.complete)
                return cells;
        }
        const coords = self.usesWebGL() ? this.coords.gl : this.coords.px;
        if (coords === null || coords === undefined)
            return null;
        var possIds = [];
        var radius = self.port.radius;
        for (var i = 0; i < coords.length/2; i++) {
            let pxX = coords[2*i];
            let pxY = coords[2*i+1];
            if (isHidden(pxX, pxY, i))
               continue;

            // If webGL is being used, we have to translate the clip space coordiante to pixel space
            if(self.usesWebGL()) {
                const [glX, glY] = self.port.projection.multiply(pxX, pxY);
                pxX = (glX + 1) / 2 * self.canvas.width;
                pxY = ((glY + 1) / 2 * -self.canvas.height) + self.canvas.height;
            }

            const x1 = pxX - radius;
            const y1 = pxY - radius;
            const x2 = pxX + radius;
            const y2 = pxY + radius;
            if ((x >= x1) && (x <= x2) && (y >= y1) && (y <= y2)) {
                const dist = Math.sqrt(Math.pow(x-pxX, 2) + Math.pow(y-pxY, 2));
                possIds.push([dist, i]);
            }
        }

        //if(DEBUG) console.timeEnd("cellSearch");
        if (possIds.length===0)
            return null;
        else {
            possIds.sort(function(a,b) { return a[0]-b[0]} ); // sort by distance

            // strip the distance information
            var ret = [];
            for (let i=0; i < possIds.length; i++) {
                ret.push(possIds[i][1]);
            }
            return ret;
        }
    };

    this.resetMarquee = function() {
       /* make the marquee disappear and reset its internal status */
       if (!self.interact)
           return;

       self.mouseDownX = null;
       self.mouseDownY = null;
       self.lastPanX = null;
       self.lastPanY = null;
       self.selectBox.style.display = "none";
       self.selectBox.style.width = 0;
       self.selectBox.style.height = 0;
    };

    this.drawMarquee = function(x1, y1, x2, y2, forceAspect) {
        /* draw the selection or zooming marquee using the DIVs created by setupMouse */
        var selectWidth = Math.abs(x1 - x2);
        var selectHeight = 0;
        if (forceAspect) {
            var aspectRatio = self.width / self.canvas.height;
            selectHeight = selectWidth/aspectRatio;
        } else
            selectHeight = Math.abs(y1 - y2);

        var minX = Math.min(x1, x2);
        var minY = Math.min(y1, y2);
        var div = self.selectBox;
        div.style.left = (minX-self.left)+"px";
        div.style.top = (minY-self.top)+"px";
        div.style.width = selectWidth+"px";
        div.style.height = selectHeight+"px";
        div.style.display = "block";
    };

    this.activatePlot = function() {
        /* draw black border around plot, remove black border from all connected plots, call onActive */
        // only need to do something if we're not already the active plot
        if (self.group===null || self.group.active===self)
            return false;

        const _bs = `3px solid ${this.isLight() ? "black" : "white"}`;
        self.activeBorderDiv.style.borderTop    = _bs;
        self.activeBorderDiv.style.borderRight  = _bs;
        self.activeBorderDiv.style.borderBottom = _bs;
        self.activeBorderDiv.style.borderLeft   = _bs;
        const prevActive = self.group.active;
        self.group.active = self;

        // only the active plot has the tool and zoom buttons
        for (const other of self.otherPlots()) {
            other.activeBorderDiv.style.border = "none";
            other.zoomDiv.style.display = "none";
            other.toolDiv.style.display = "none";
        }
        if (hasToolbar()) {
            moveControls(prevActive, false);
            moveControls(self, true);
        } else {
            self.zoomDiv.style.display = "block";
            self.toolDiv.style.display = "block";
        }

        // notify the UI
        self.onActiveChange(self);
        return true;
    }

    this.isSplit = function() {
        /* return true if this renderer is one of several panels = is in split screen or grid mode */
        return self.group!==null;
    }

    this.isActivePlot = function() {
        /* true if this plot is alone or the active panel of its group */
        return self.group===null || self.group.active===self;
    }

    this.otherPlots = function() {
        /* return the other panels of our group, in layout order */
        if (self.group===null)
            return [];
        return self.group.plots.filter((p) => p!==self);
    }

    this.colorPlots = function() {
        /* the panels that show the same colors and hidden cells as we do: all panels of a grid
         * (group.shareColors), otherwise just us. Split screen panels have their own colors. */
        if (self.group && self.group.shareColors)
            return self.group.plots;
        return [self];
    }

    this.syncPlots = function() {
        /* return the other panels that show the same layout as we do and so follow our zoom and pan */
        return self.otherPlots().filter((p) => p.coords && self.coords && p.coords.orig===self.coords.orig);
    }

    /* The split screen code in cellBrowser.js was written for two panels: from the active plot,
     * childPlot is the other one, from the inactive one, parentPlot is the active one. With more
     * than two panels, childPlot is the first inactive one. */
    Object.defineProperty(this, "childPlot", {get: function() {
        if (self.group===null || self.group.active!==self)
            return null;
        return self.otherPlots()[0] || null;
    }});
    Object.defineProperty(this, "parentPlot", {get: function() {
        if (self.group===null || self.group.active===self)
            return null;
        return self.group.active;
    }});

    // https://stackoverflow.com/questions/73187456/canvas-determine-if-point-is-on-line
    //function distancePointFromLine(x0, y0, x1, y1, x2, y2) {
          //return Math.abs((x2 - x1) * (y1 - y0) - (x1 - x0) * (y2 - y1)) / Math.sqrt((x2 - x1) ** 2 + (y2 - y1) ** 2)
    //}
    function pDistance(x, y, x1, y1, x2, y2) {
      /* distance of point from line segment, copied from https://stackoverflow.com/questions/849211/shortest-distance-between-a-point-and-a-line-segment */
      var A = x - x1;
      var B = y - y1;
      var C = x2 - x1;
      var D = y2 - y1;

      var dot = A * C + B * D;
      var len_sq = C * C + D * D;
      var param = -1;
      if (len_sq != 0) //in case of 0 length line
          param = dot / len_sq;

      var xx, yy;

      if (param < 0) {
        xx = x1;
        yy = y1;
      }
      else if (param > 1) {
        xx = x2;
        yy = y2;
      }
      else {
        xx = x1 + param * C;
        yy = y1 + param * D;
      }

      var dx = x - xx;
      var dy = y - yy;
      return Math.sqrt(dx * dx + dy * dy);
    }

    this.onMouseMove = function(ev) {
        /* called when the mouse is moved over the Canvas */

        // set a timer so we can get "hover" functionality without too much CPU
        if (self.timer!==null)
            clearTimeout(self.timer);
        self.timer = setTimeout(self.onNoMouseMove, 130);

        // label hit check requires canvas coordinates x/y
        var clientX = ev.clientX;
        var clientY = ev.clientY;
        var canvasTop = self.top;
        var canvasLeft = self.left;
        var xCanvas = clientX - canvasLeft;
        var yCanvas = clientY - canvasTop;

        // when the cursor is over a label, change it to a hand, but only when there is no marquee
        if (self.plotLabelBbox!==null && self.mouseDownX === null) {
            var labelInfo = self.labelAt(xCanvas, yCanvas);
            const oldHoverIdx = self.hoverLabelIdx;
            self.hoverLabelIdx = (labelInfo===null) ? null : labelInfo[1];
            const drawCount = self.drawCount;
            if (labelInfo===null) {
                self.canvas.style.cursor = self.canvasCursor;
                self.onNoLabelHover(ev);
            } else {
                self.canvas.style.cursor = 'pointer'; // not 'hand' anymore ! and not 'grab' yet!
                if (self.onLabelHover!==null)
                    self.onLabelHover(labelInfo[0], labelInfo[1], ev);
                }
            // the hover callbacks usually redraw (to fatten the cluster), but not always
            if (self.hoverLabelIdx!==oldHoverIdx && self.drawCount===drawCount)
                self.drawDots();
        }

        // when the cursor is over a line, trigger callback
        if (self.onLineHover && self.coords.lineLabels) {
            var lineLabel = self.lineAt(xCanvas, yCanvas);
            self.onLineHover(lineLabel, ev);
        }       

        if (self.mouseDownX!==null) {
            // we're panning
            if (((ev.altKey || self.dragMode==="move")) && (self.usesWebGL() || self.panCopy!==null)) {
                // Note: If using webGL, we transelate relatively not absolutely, so use the last movement position
                const xDiff = (self.usesWebGL() ? self.lastMouseX : self.mouseDownX) - clientX;
                const yDiff = (self.usesWebGL() ? self.lastMouseY : self.mouseDownY) - clientY;
                self.panBy(xDiff, yDiff);
            }
            else if (self.dragMode === "lasso") {
               var cx = clientX - self.left;
               var cy = clientY - self.top;
               self.lassoPath.push([cx, cy]);
               var lctx = self.lassoCtx;
               lctx.clearRect(0, 0, self.lassoCanvas.width, self.lassoCanvas.height);
               lctx.beginPath();
               lctx.strokeStyle = "rgba(0,0,0,0.8)";
               lctx.lineWidth = 1.5;
               lctx.setLineDash([4, 3]);
               lctx.moveTo(self.lassoPath[0][0], self.lassoPath[0][1]);
               for (var k = 1; k < self.lassoPath.length; k++)
                   lctx.lineTo(self.lassoPath[k][0], self.lassoPath[k][1]);
               lctx.stroke();
            } else  {
               // zooming or selecting
               var forceAspect = false;
               var anyKey = (ev.metaKey || ev.altKey || ev.shiftKey);
               if ((self.dragMode==="zoom" && !anyKey) || ev.metaKey )
                   forceAspect = true;
               self.drawMarquee(self.mouseDownX, self.mouseDownY, clientX, clientY, forceAspect);
            }
        }

        // save mouse pos for onNoMouseMove timer handler and WebGL panning
        self.lastMouseX = ev.clientX;
        self.lastMouseY = ev.clientY;
    };

    this.onMouseLeave = function(ev) {
        /* when the mouse leaves the canvas while over a label, stop showing that label as hovered */
        if (self.hoverLabelIdx===null)
            return;
        self.hoverLabelIdx = null;
        const drawCount = self.drawCount;
        self.onNoLabelHover(ev);
        if (self.drawCount===drawCount)
            self.drawDots();
    };

    this.onNoMouseMove = function() {
        /* called after some time has elapsed and the mouse has not been moved */
        if (self.coords.px===null)
            return;
        var x = self.lastMouseX - self.left; // need canvas, not screen coordinates
        var y = self.lastMouseY - self.top;
        var cellIds = self.cellsAt(x, y);
        // only call onNoCellHover if callback exists and there is nothing selected
        if (cellIds===null && self.onNoCellHover!==null && self.selCells===null)
                self.onNoCellHover();
        else if (self.onCellHover!==null)
                self.onCellHover(cellIds);
    };


    this.onMouseDown = function(ev) {
    /* user clicks onto canvas */
       if (self.activatePlot())
           return; // ignore the first click into the plot, if it was the activating click
       debug("background mouse down");
       var clientX = ev.clientX;
       var clientY = ev.clientY;
       if ((ev.altKey || self.dragMode==="move") && !ev.shiftKey && !ev.metaKey) {
           debug("alt key or move mode: starting panning");
           self.panStart();
       }
       self.mouseDownX = clientX;
       self.mouseDownY = clientY;
    };

    this.onMouseUp = function(ev) {
       debug("background mouse up");
       // these are screen coordinates
       var clientX = ev.clientX;
       var clientY = ev.clientY;
       var mouseDidNotMove = (self.mouseDownX === clientX && self.mouseDownY === clientY);

       if (self.panCopy!==null && !mouseDidNotMove) {
           debug("ending panning operation");
           self.panEnd();
           self.mouseDownX = null;
           self.mouseDownY = null;
           self.drawDots();
           return;
       } else {
           // abort panning
           self.panCopy = null;
       }

       if (self.mouseDownX === null && self.lastPanX === null)  {
           // user started the click outside of the canvas: do nothing
           debug("first click must have been outside of canvas");
           return;
       }

       // the subsequent operations require canvas coordinates x/y
       var canvasTop = self.top;
       var canvasLeft = self.left;
       var x1 = self.mouseDownX - canvasLeft;
       var y1 = self.mouseDownY - canvasTop;
       var x2 = clientX - canvasLeft;
       var y2 = clientY - canvasTop;

       // lasso select: close polygon and select enclosed cells
       if (self.dragMode === "lasso" && self.lassoPath.length > 2) {
           if (!ev.shiftKey)
               self.selectClear(true);
           self.selectInLasso(self.lassoPath);
           self.lassoPath = [];
           self.lassoCtx.clearRect(0, 0, self.lassoCanvas.width, self.lassoCanvas.height);
           self.mouseDownX = null;
           self.mouseDownY = null;
           self.drawDots();
           return;
       }

       // user did not move the mouse, so this is a click
       if (mouseDidNotMove) {
            // recognize a double click -> zoom
            if (self.lastClick!==undefined && x2===self.lastClick[0] && y2===self.lastClick[1]) {
                self.zoomBy(1.33);
                self.lastClick = [-1,-1];
            } else {
                self.lastClick = [x2, y2];
            }

            if (self.dragMode === "clusterSelect") {
                var clusterCellIds = self.cellsAt(x2, y2);
                if (clusterCellIds !== null && clusterCellIds.length > 0) {
                    if (!ev.shiftKey)
                        self.selectClear(true);
                    var colIdx = self.col.arr[clusterCellIds[0]];
                    self.selectByColor(colIdx);
                    self.drawDots();
                } else {
                    var csLabelInfo = self.labelAt(x2, y2);
                    if (csLabelInfo !== null && self.doDrawLabels && self.onLabelClick !== null)
                        self.onLabelClick(csLabelInfo[0], csLabelInfo[1], ev);
                    else {
                        self.selectClear();
                        self.drawDots();
                    }
                }
                self.mouseDownX = null;
                self.mouseDownY = null;
                return;
            }

            var labelInfo = self.labelAt(x2, y2);
            if (labelInfo!==null && self.doDrawLabels)
                self.onLabelClick(labelInfo[0], labelInfo[1], ev);
            else {
                var clickedCellIds = self.cellsAt(x2, y2);
                // click on a cell -> update selection and redraw
                if (clickedCellIds!==null && self.onCellClick!==null) {
                    self.selectClear(true);
                    for (var i = 0; i < clickedCellIds.length; i++) {
                        self.selCells.add(clickedCellIds[i]);
                    }
                    self.drawDots();
                    self.onCellClick(clickedCellIds, ev);

                }
                else {
                // user clicked onto background:
                // reset selection and redraw
                    debug("not moved at all: reset "+clientX+" "+self.mouseDownX+" "+self.mouseDownY+" "+clientY);
                    self.selectClear();

                    self.drawDots();
                }

                self.lastPanX = null;
                self.lastPanY = null;
            }
            self.mouseDownX = null;
            self.mouseDownY = null;
            return;
       }
       //debug("moved: reset "+x+" "+mouseDownX+" "+mouseDownY+" "+y);

       // it wasn't a click, so it was a drag
       var anyKey = (ev.metaKey || ev.altKey || ev.shiftKey);

       // zooming
       if ((self.dragMode==="zoom" && !anyKey) || ev.metaKey ) {
            // get current coords of the marquee in canvas pixels
            var div = self.selectBox;
            let zoomX1 = parseInt(div.style.left.replace("px",""));
            let zoomY1 = parseInt(div.style.top.replace("px",""));
            let zoomX2 = zoomX1+parseInt(div.style.width.replace("px",""));
            let zoomY2 = zoomY1+parseInt(div.style.height.replace("px",""));
            zoomY1 = self.canvas.height - zoomY1;
            zoomY2 = self.canvas.height - zoomY2;
            self.zoomTo(zoomX1, zoomY1, zoomX2, zoomY2);
            // switch back to the mode before zoom was clicked
            if (self.prevMode) {
                self.activateMode(self.prevMode);
                self.prevMode = null;
            }


       }
       // marquee select
       else if ((self.dragMode==="select" && !anyKey) || ev.shiftKey ) {
           if (! ev.shiftKey)
               self.selectClear(true);
           self.selectInRect(x1, y1, x2, y2);
       }
       else {
           debug("Internal error: no mode?");
       }

       self.resetMarquee();

       self.drawDots();
    };

    function glCoordsToPx(glCoords, plotWidth, plotHeight) {
        /* convert WebGL coordinates to canvas pixels with the current zoom and pan, like the vertex
         * shader does. Hidden and off-screen cells get HIDCOORD. */
        const projection = self.port.projection;
        const hidden = self.coords.hidden;
        const count = glCoords.length/2;
        const px = new Float32Array(glCoords.length);
        for (let i = 0; i < count; i++) {
            const x = glCoords[2*i];
            const y = glCoords[2*i+1];
            if (isHidden(x, y, i)) {
                px[2*i] = HIDCOORD;
                px[2*i+1] = HIDCOORD;
                continue;
            }
            const [clipX, clipY] = projection.multiply(x, y);
            px[2*i]   = (clipX + 1) / 2 * plotWidth;
            px[2*i+1] = (1 - clipY) / 2 * plotHeight; // clip space y points up, pixels go down
        }
        return px;
    }

    function drawCirclesSvg(svgLines, pxCoords, coordColors, colors, radius, alpha, selCells) {
    /* add SVG text to the array svgLines. pxCoords are canvas pixels, HIDCOORD = not shown. */
       debug("Drawing "+coordColors.length+" circles with SVG renderer");
       var count = 0;
       for (var i = 0; i < pxCoords.length/2; i++) {
           var pxX = pxCoords[2*i];
           var pxY = pxCoords[2*i+1];
           if (pxX===HIDCOORD && pxY===HIDCOORD)
               continue;
           var col = colors[coordColors[i]];

           svgLines.push("<circle cx='"+pxX+"' cy='"+pxY+"' r='"+radius+"' fill-opacity='"+alpha+"' fill='#"+col+"' />");
           count++;
       }
       return count;
    }

    this.onWheel = function(ev) {
        /* called when the user moves the mouse wheel */
        if (!self.isActivePlot())
            return;
        debug(ev);
        var normWheel = normalizeWheel(ev);
        debug(normWheel);
        var pxX = ev.clientX - self.left;
        var pxY = ev.clientY - self.top;
        var spinFact = 0.1;
       if (ev.ctrlKey) // = OSX pinch and zoom gesture (and no other OS/mouse combination?)
            spinFact = 0.08;  // is too fast, so slow it down a little
        var zoomFact = 1-(spinFact*normWheel.spinY);
        debug("Wheel Zoom by "+zoomFact);
        self.zoomBy(zoomFact, pxX, pxY);
        self.drawDots();
        ev.preventDefault();
        ev.stopPropagation();
    };

    this.setupMouse = function() {
        const canvas = self.usesWebGL() ? this.labelCanvas : this.canvas;
       // setup the mouse callbacks
       canvas.addEventListener('mousedown', self.onMouseDown);
       canvas.addEventListener("mousemove", self.onMouseMove);
       canvas.addEventListener("mouseleave", self.onMouseLeave);
       canvas.addEventListener("mouseup", self.onMouseUp);
       // when the user moves the mouse, the mouse is often NOT on the canvas,
       // but on the marquee box, so connect this one, too.
       self.selectBox.addEventListener("mouseup", self.onMouseUp);

       canvas.addEventListener("wheel", self.onWheel);
    };

    this.setShowLabels = function(trueOrFalse) {
        /* this is separate from setLabelField, so you can switch it off and on quickly */
        self.doDrawLabels = trueOrFalse;
        // a label that is hidden cannot be hovered: end its fattening. Hovering the legend fattens a
        // cluster also when the labels are hidden.
        if (!trueOrFalse)
            self.fatIdx = null;
    }
        
    this.setLabelField = function(fieldName) {
        /* this is only to keep track of what the current label field is. 
           Switches off label drawing if fieldName is null */
        self.activeLabelField = fieldName;
        self.setShowLabels( fieldName!==null )
    };

    this.getLabelField = function(fieldName) {
        return self.activeLabelField;
    };

    this.getLabels = function() {
        /* get current labels */
        var ret = [];
        var labels = self.plotLabels;
        if (!labels) return ret;
        for (var i = 0; i<labels.length; i++)
            ret.push(labels[i][2]);
        return ret;
    }

    this.setLabels = function(newLabels) {
        /* set new label text */
        if (!self.plotLabels || newLabels.length!==self.plotLabels.length) {
            debug("maxPlot:setLabels error: new labels have wrong length.");
            return;
        }

        for (var i = 0; i<newLabels.length; i++)
            self.plotLabels[i][2] = newLabels[i];

        self.plotPxLabels = scaleLabels(
            self.plotLabels,
            self.usesWebGL() ? self.port.projection.pxBounds(self.glRange(), self.canvas.width, self.canvas.height) : self.port.zoomRange,
            self.port.radius,
            self.canvas.width,
            self.canvas.height
        );

        if (self.coords.annots) {
            let pxAnnots = scaleLabels(
                self.coords.annots,
                self.usesWebGL() ? self.port.projection.pxBounds(self.glRange(), self.canvas.width, self.canvas.height) : self.port.zoomRange,
                self.port.radius,
                self.canvas.width,
                self.canvas.height
            );
            for (let pxa of pxAnnots)
                self.plotLabels.push(pxa);
        }
    };

    this._setLines = function(lines, attrs) {
        /* set the line attributes */
        if (lines===undefined)
            return;
        self.coords.lines = lines;

        if (!attrs)
            self.coords.lineAttrs = {};
        else
            self.coords.lineAttrs = attrs;

        // save the labels elsewhere. Labels are optional.
        if (lines[0].length > 4) {
            var lineLabels = []
            for (var i=0; i<lines.length; i++) {
                lineLabels.push(lines[i][4]);
            }
            self.coords.lineLabels = lineLabels;
        }
    }

    this.activateMode = function(modeName) {
    /* switch to one of the mouse drag modes: zoom, select or move */
        if (modeName==="zoom")
            self.prevMode = self.dragMode;
        else
            self.prevMode = null;

        self.dragMode=modeName;

        var cursor = null;

        if (modeName==="move")
            cursor = 'all-scroll';
        else if (modeName==="zoom")
            cursor = "zoom-in"
        else if (modeName=="select")
            cursor = 'crosshair';
        else if (modeName === "lasso")
            cursor = 'crosshair';
        else if (modeName === "clusterSelect")
            cursor = 'crosshair';
        //else
            //cursor= 'default';

        self.canvas.style.cursor = cursor;
        self.canvasCursor = cursor;

        self.resetMarquee();

        if (self.interact) {
            self.icons["move"].style.backgroundColor = this.isLight() ? gButtonBackground : gButtonDarkBackground;
            self.icons["zoom"].style.backgroundColor = this.isLight() ? gButtonBackground : gButtonDarkBackground;
            self.icons["select"].style.backgroundColor = this.isLight() ? gButtonBackground : gButtonDarkBackground;
            if (self.icons["lasso"])
                self.icons["lasso"].style.backgroundColor = this.isLight() ? gButtonBackground : gButtonDarkBackground;
            if (self.icons["clusterSelect"])
                self.icons["clusterSelect"].style.backgroundColor = this.isLight() ? gButtonBackground : gButtonDarkBackground;
            self.icons[modeName].style.backgroundColor = this.isLight() ? gButtonBackgroundClicked : gButtonDarkBackgroundClicked;
        }
        if (self.lassoCanvas) {
            self.lassoCanvas.style.display = (modeName === "lasso") ? "block" : "none";
            if (modeName !== "lasso") {
                self.lassoPath = [];
                self.lassoCtx.clearRect(0, 0, self.lassoCanvas.width, self.lassoCanvas.height);
            }
        }
        if (self.group && self.group.active===self)
            for (const other of self.otherPlots())
                other.activateMode(modeName);
    }

    this.randomDots = function(n, radius, mode) {
        /* draw x random dots with x random colors*/
	function randomArray(ArrType, length, max) {
            /* make Array and fill it with random numbers up to max */
            var arr = new ArrType(length);
            for (var i = 0; i<length; i++) {
                arr[i] = Math.round(Math.random() * max);
            }
            return arr;
	}

        if (mode!==undefined)
            self.mode = mode;
        self.port.radius = radius;
	self.setCoords(randomArray(Uint16Array, 2*n, 65535));
	self.setColors(["FF0000", "00FF00", "0000FF", "CC00CC", "008800"]);
	self.setColorArr(randomArray(Uint8Array, n, 4));

        if(DEBUG) console.time("draw");
        self.drawDots();
        if(DEBUG) console.timeEnd("draw");
        return self;
    };

    this.split = function() {
        /* split screen: add a second panel. Returns the new panel. */
        return self.addPanel();
    };

    this.addPanel = function(ownProjection) {
        /* create a new renderer that is a copy of this one and add it to our group of panels, after
         * the last one. All panels share the space this plot or its group had, see quickResize().
         * They initially share the .coords but setCoords() can break that relationship.
         * ownProjection=true: the panel zooms on its own, for a panel that will show another layout.
         * Returns the new panel.
         * */
        var totalWidth  = self.group ? self.group.width  : self.width;
        var totalHeight = self.group ? self.group.height : self.canvas.height+gStatusHeight;
        var plotCount   = self.group ? self.group.plots.length : 1;
        var first       = self.group ? self.group.plots[0] : self;

        // the new panel is created at its final place, the others are moved further down
        var shape = gridShape(plotCount+1, totalWidth, totalHeight);
        var newWidth  = totalWidth / shape.cols;
        var newHeight = totalHeight / shape.rows;
        var newTop    = first.top  + Math.floor(plotCount / shape.cols) * newHeight;
        var newLeft   = first.left + (plotCount % shape.cols) * newWidth;

        var newDiv = document.createElement('div');
        newDiv.id = "mpPlot"+(plotCount+1);
        document.body.appendChild(newDiv);

        var opts = cloneObj(self.globalOpts);
        opts.showClose = true;

        var plot2 = new MaxPlot(newDiv, newTop, newLeft, newWidth, newHeight, {drawMode: self.mode, lightMode: self.lightMode, "showClose" : true, "showSliders" : false});

        plot2.statusLine.style.display = "none";

        plot2.port = Object.assign({}, self.port);
        plot2.port.initZoom  = Object.assign({}, self.port.initZoom);
        // For canvas-2D spatial datasets, scaleBackground permanently mutates zoomRange for
        // aspect-ratio correction.  The parent's zoomRange is already AR-corrected for its
        // (wider) canvas, so copying it to the child and then calling scaleBackground again
        // for the child's narrower canvas would double-extend it.  Always start from initZoom
        // so the child's scaleBackground computes the correct AR correction from scratch.
        // For non-spatial datasets the AR logic is never triggered so the copy is harmless.
        plot2.port.zoomRange = Object.assign({}, self.port.initZoom);
        plot2.selCells = self.selCells;

        // For spatial datasets (those with a background image), give the child its own
        // projection matrix so each panel can apply aspect-ratio correction independently
        // without the panels interfering with each other.  Zoom/pan operations explicitly
        // mirror the parent's state onto the child projection (see zoomBy, zoom100, etc.).
        // For non-spatial datasets the original shared-projection behaviour is preserved.
        if ((self.background || ownProjection) && self.usesWebGL()) {
            const p = self.port.projection;
            plot2.port.projection = new Matrix4();
            plot2.port.projection.setBounds(p.left, p.right, p.top, p.bottom, false);
        }

        // Give the child its own coords wrapper so child.scaleData() can compute its own
        // coords.px (scaled for the child's canvas size) without overwriting the parent's.
        // All underlying data arrays (orig, gl, hidden, selected, lines, etc.) remain shared.
        plot2.coords = Object.assign({}, self.coords);

        /* Give the child plot its own label state so each side can label independently.
         * Initially they point at the same array (read-only), but setLabelCoords()
         * will replace the reference so they diverge without affecting each other. */
        plot2.plotLabels    = self.plotLabels;
        plot2.plotPxLabels  = self.plotPxLabels;
        plot2.plotLabelBbox = self.plotLabelBbox;
        plot2.activeLabelField = self.activeLabelField;
        // labels turned off by the layout (showLabels in coords): the new panel shows the same layout,
        // so it starts the same way, and switching it to a layout with labels turns them back on
        plot2.labelsHiddenByLayout = self.labelsHiddenByLayout;

        plot2.col = {};
        plot2.col.arr = self.col.arr;
        plot2.setColors(self.col.pal); // initializes the flipbook slider on the child panel

        if (self.background)
            plot2.setBackground (self.background.image);
        // both panels show the same layout until one of them changes it, see setBackground()
        self.shareBackground = true;
        plot2.shareBackground = true;

        plot2.onLabelClick = self.onLabelClick;
        plot2.onCellClick = self.onCellClick;
        plot2.onCellHover = self.onCellHover;
        plot2.onNoCellHover = self.onNoCellHover;
        plot2.onSelChange = self.onSelChange;
        plot2.onLabelHover = self.onLabelHover;
        plot2.onNoLabelHover = self.onNoLabelHover;
        plot2.onActiveChange = self.onActiveChange;
        plot2.onWebglEvent = self.onWebglEvent;
        plot2.onNeedOutlines = self.onNeedOutlines;
        plot2.onNeedOutlineIndex = self.onNeedOutlineIndex;
        plot2.onNeedOutlineTiles = self.onNeedOutlineTiles;
        plot2.showOutlines = self.showOutlines;

        if(self.usesWebGL()) {
            // Initialiaze WebGL buffers on child plot. keepAspectRatio coords depend on the canvas
            // size, so the narrower child panel needs its own.
            if (plot2.coords.keepAspectRatio)
                plot2.setCoordsWebGL();
            else
                plot2.bindBuffer(2, plot2.a_Position, plot2.coords.gl, plot2.ctx.FLOAT);

            plot2.bindColors();     // binds a_Color and a_ColID
            plot2._bindSelected();  // binds a_Selected from shared selCells

            plot2.bindBuffer(1, plot2.a_Hidden, plot2.coords.hidden, plot2.ctx.UNSIGNED_BYTE);
        }

        if (self.group===null)
            self.group = {plots: [self], active: self, width: totalWidth, height: totalHeight, top: self.top, left: self.left, bar: null};
        self.group.plots.push(plot2);
        plot2.group = self.group;

        // lay out all panels; will call scaleData()
        self.setSize(totalWidth, totalHeight, false);

        const active = self.group.active;
        if (active.usesWebGL())
            active.syncChildProjection(); // start the new panel at the view of the active one

        plot2.drawDots();

        const _borderStyle = `3px solid ${active.isLight() ? "black" : "white"}`;
        active.activeBorderDiv.style.borderTop    = _borderStyle;
        active.activeBorderDiv.style.borderRight  = _borderStyle;
        active.activeBorderDiv.style.borderBottom = _borderStyle;
        active.activeBorderDiv.style.borderLeft   = _borderStyle;
        plot2.zoomDiv.style.display = "none";
        plot2.toolDiv.style.display = "none";

        return plot2;
    };

    this.addFlipbookSlider = function() {
        var contDiv = document.createElement('div');
        contDiv.style.width = "100%";
        contDiv.style.display = "none";
        contDiv.style.position = "absolute";
        contDiv.style.bottom = "48px";
        contDiv.id = "mpFlipbookCont";
        let fromLeft = 55;
        contDiv.style.left = fromLeft+"px";
        contDiv.style.zIndex = "10";

        var labelDiv = document.createElement('span');
        //labelDiv.style.fontWeight = "bold";
        labelDiv.className = "mpFlipbookLabel";
        labelDiv.textContent = "Quickflip through annotations:"

        var sliderDiv = document.createElement('div');
        sliderDiv.style.height = "8px";
        sliderDiv.style.marginTop = "4px";
        sliderDiv.id = "mpFlipbook";

        contDiv.appendChild(labelDiv);
        contDiv.appendChild(sliderDiv);

        self.div.appendChild(contDiv);
        self.flipBookEl = sliderDiv;
        self.flipBookCont = contDiv;
    }

    this.hideFlipbook = function() {
        if (self.flipBookCont) self.flipBookCont.style.display = "none";
    }
    this.showFlipbook = function() {
        if (self.flipBookCont) self.flipBookCont.style.display = "";
    }

    this.removePanel = function(plot) {
        /* remove a panel from our group, the others share its space. The active panel cannot be
         * removed, activate another one first. Returns true if the panel was removed. */
        const g = self.group;
        if (g===null || plot===g.active || g.plots.indexOf(plot)===-1)
            return false;
        g.plots = g.plots.filter((p) => p!==plot);
        plot.group = null;
        plot.stopWebglWatch();
        plot.div.remove();

        const first = g.plots[0];
        first.setPos(g.top, g.left);
        if (g.plots.length===1) {
            first.setToolbar(false);
            first.group = null;
            first.activeBorderDiv.style.border = "none";
            first.statusLine.style.display = "";
        }
        first.setSize(g.width, g.height, false);
        return true;
    }

    this.unsplit = function() {
        /* remove all other panels, this one gets all their space */
        if (self.group===null)
            return;
        self.activatePlot();
        for (const other of self.otherPlots())
            self.removePanel(other);
    }

    this.getWidth = function() {
        /* return total size of renderer, including any split child renderers */
        if (self.group)
            return self.group.width;
        else
            return self.width;
    }

    this.destroy = function() {
        self.stopWebglWatch();
        self.div.remove(); // remove all DOM objects
        self.initPlot(); // free memory
    }

    this.calcMedian = function(coords, values, names, numNames) {
        /* given an array of coordinates (x at even positions, y at odd positions) and an array of names for each of them
         * return the median for each name as an object name -> array of [x, y, count]
         * if names is undefined, will use numNames and convert to two decimals 
         * */
        var calc = {};
        for (var i = 0, I = values.length; i < I; i++) {
            var label = null;
            if (names) {
                label = names[values[i]];
            } else {
                label = numNames[i].toFixed(2);
            }
            if (calc[label] === undefined) {
                calc[label] = [[], [], 0]; // all X, all Y, count
            }
            var x = coords[i * 2];
            var y = coords[i * 2 + 1];

            // Skip hidden cells. HIDCOORD is the sentinel cbBuild writes for
            // cells that have no coordinate in this layout (common in spatial
            // datasets where each layout shows one slide). Non-WebGL also uses
            // it for user-hidden cells; WebGL tracks user-hide separately in
            // coords.hidden[i]. We don't use isHidden() because its WebGL
            // branch does a viewport-bounds check in clip space, but coords
            // here are in data space — that check would drop almost everything
            // and labels would collapse to the canvas center. Labels follow
            // the data, not the current zoom/pan.
            if (x === HIDCOORD && y === HIDCOORD)
                continue;
            if (self.usesWebGL() && self.coords.hidden && self.coords.hidden[i] === 1)
                continue;

            calc[label][0].push(x);
            calc[label][1].push(y);
            calc[label][2] += 1;
        }
        return calc;
    }

    // object constructor code
    self.initCanvas(div, top, left, width, height, args);
    self.initPlot(args);
}

/**
 * Orthographic Projection Matrix
 * src: scratchapixel.com
 * 2 / (r - l)      0      0 -(r + l) / (r - l)
 *      0      2 / (t - b) 0 -(t + b) / (t - b)
 *      0           0      1          0
 *      0           0      0          1
 */
class Matrix4 {
  constructor() {
    this.elements = new Float32Array(16);
    this.reset();
  }

  reset() {
    this.left = -1;
    this.right = 1;
    this.top = 1;
    this.bottom = -1;

    for(let i = 0; i < 16; i++) {
      this.elements[i] = i % 5 == 0 ? 1 : 0;
    }
  }

  get width() {return this.right - this.left;}
  get height() {return this.top - this.bottom;}

  // Given the values of left, right, top, and bottom,
  // find the values of the matrix
  calculate() {
    this.elements[0] = 2 / (this.right - this.left);
    this.elements[3] = - (this.right + this.left) / (this.right - this.left);

    this.elements[5] = 2 / (this.top - this.bottom);
    this.elements[7] = - (this.top + this.bottom) / (this.top - this.bottom);
  }

  print() {
    let output = "";
    for(let i = 0; i < 16; i++) {
      output += this.elements[i];

      if(i % 4 == 3) {
        if(i != 15) {
          output += "\n";
        }
      } else {
        output += ", "
      }
    }

    console.log(output);
    console.log(this.left, this.right, this.top, this.bottom);
  }

  // Translate: Shift borders by -u and -v (so that points move x and y relative to the canvas)
  translate(x, y) {
    // Safety check
    if(x === undefined || x === null) x = 0;
    if(y === undefined || y === null) y = 0;

    // Scale x and y relative to the canvas
    const u = x * this.width / 2;
    const v = y * this.height / 2;

    this.left -= u;
    this.right -= u;
    this.top -= v;
    this.bottom -= v;
    this.calculate();
  }

  // Scale:
  scale(zoomFactor, x, y) {
    // Safety check
    if(zoomFactor === undefined || zoomFactor === null || zoomFactor == 1 || zoomFactor <= 0) return;
    if(x === undefined || x === null) x = 0;
    if(y === undefined || y === null) y = 0;

    if(x < -1) x = -1;
    if (x > 1) x = 1;
    if (y < -1) y = -1;
    if (y > 1) y = 1;

    // x and y are relative to the box. Find the coordinates in space
    const [u, v] = this.getCoordinates(x, y);

    // Now calculate the new boundary positions
    this.left = u - (u - this.left) / zoomFactor;
    this.right = u + (this.right - u) / zoomFactor;
    this.top = v + (this.top - v) / zoomFactor;
    this.bottom = v - (v - this.bottom) / zoomFactor;

    this.calculate();
  }

  // Resize the viewport to the given bounds
  setBounds(l, r, t, b, rescale = true) {
    // Safety check
    if(l > r || b > t) throw new Error(`Invalid Bounds:\nleft: ${l}\tright: ${r}\ntop: ${t}\tbottom: ${b}`);

    let sl, sb, sr, st;
    if(rescale) {
        // If requested, find each set of coordinates in space
        // (By default, assumes provided coordinates are relative to canvas, not clip space)
        [sl, sb] = this.getCoordinates(l, b);
        [sr, st] = this.getCoordinates(r, t);
    } else {
        // No rescale requested. Just use given coordiantes
        [sl, sb] = [l, b];
        [sr, st] = [r, t];
    }

    // Set the new bounds and recalculate
    this.left = sl;
    this.right = sr;
    this.top = st;
    this.bottom = sb;
    this.calculate();
  }

  /**
   * Convert canvas coordinates (-1 ≤ x, y ≤ 1) to clip space coordinates
   * Assumes x and y are 0 if left undefined
   * 
   * @param {Number} x Canvas x-coordinate
   * @param {Number} y Canvas y-coordinate
   * @returns (x, y) coordinates in clip space
   */
  getCoordinates(x, y) {
    const u = (x === undefined || x === null) ? 0 : this.left + (this.width / 2) + ((this.width * x) / 2);
    const v = (y === undefined || y === null) ? 0 : this.bottom + (this.height / 2) + ((this.height * y) / 2);
    return [u, v];
  }

  /**
   * Multiply the provided coordinates (-1 ≤ x, y ≤ 1) by this as a transformation
   * 
   * @param {Number} x 
   * @param {Number} y 
   */
  multiply(x, y) {
    return [(2*x - this.left - this.right) / this.width, (2*y - this.top - this.bottom) / this.height];
  }

  /**
   * Convert the current transformation to pixel space
   * 
   * @param {Object} zr The initial zoomrange
   * @param {Number} canvWidth
   * @param {Number} canvHeight
   */
  pxBounds(zr, canvWidth, canvHeight) {
    const pxSpanX = zr.maxX - zr.minX;
    const pxSpanY = zr.maxY - zr.minY;
    const pxCenterX = zr.minX + pxSpanX / 2;
    const pxCenterY = zr.minY + pxSpanY / 2;
    const [glCenterX, glCenterY] = this.multiply(0, 0);

    const [pxScaleFactorX, pxScaleFactorY] = [pxSpanX / canvWidth, pxSpanY / canvHeight]
    const [glScaleFactorX, glScaleFactorY] = [this.width / 2, this.height / 2];

    const newPxCenterX = pxCenterX - glCenterX * (canvWidth / 2) * pxScaleFactorX * glScaleFactorX;
    const newPxCenterY = pxCenterY - glCenterY * (canvHeight / 2) * pxScaleFactorY * glScaleFactorY;

    const newMinX = newPxCenterX - pxSpanX / 2 * glScaleFactorX;
    const newMaxX = newPxCenterX + pxSpanX / 2 * glScaleFactorX;
    const newMinY = newPxCenterY - pxSpanY / 2 * glScaleFactorY;
    const newMaxY = newPxCenterY + pxSpanY / 2 * glScaleFactorY;

    return {
        minX: newMinX,
        maxX: newMaxX,
        minY: newMinY,
        maxY: newMaxY
    }
  }
}
