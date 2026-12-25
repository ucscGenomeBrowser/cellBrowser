// scDb: a class accessing single cell data from a URL
'use strict';
/*jshint globalstrict: true*/
/* jshint -W104 */  // allow some es6 parts (const)
/* jshint -W117 */  // ignore undefined classes

/* a module with some helper functions */
var cbUtil = (function () {
    var my = {};

    const DEBUG = false;

    // the byte range warning message will be shown only once, so we need a global flag
    my.byteRangeWarningShown = false;

    // ---- checking every reply from the web server ----
    // All requests for data go through one of: jQuery.ajax (checked once for all calls by my.installAjaxCheck),
    // my.loadFile, my.loadTsvUrl or my.fetch. Each of them calls my.checkReply. A wifi login page, a captcha or a
    // proxy block page sends back HTML instead of the data. Without this check the HTML is parsed as JSON, TSV or
    // binary numbers, and the page hangs or shows wrong plots without an error. With it, the user sees a hard
    // error and all further requests are stopped.

    my.badReplyStopped = false;  // true after a bad reply: no more requests are sent

    var cCaptchaRe = /captcha|challenge-platform|cf-chl|turnstile|are you a robot|verify (that )?you are (a )?human|unusual traffic/i;

    function textHead(body) {
        /* the first 2000 characters of a reply, as text. body: string, ArrayBuffer, typed array, object or null */
        if (body===null || body===undefined)
            return "";
        if (typeof body==="string")
            return body.slice(0, 2000);
        let bytes = null;
        if (body instanceof ArrayBuffer)
            bytes = new Uint8Array(body, 0, Math.min(2000, body.byteLength));
        else if (ArrayBuffer.isView(body))
            bytes = new Uint8Array(body.buffer, body.byteOffset, Math.min(2000, body.byteLength));
        if (bytes===null)
            return ""; // already parsed JSON: it was not HTML
        let s = "";
        for (let i=0; i < bytes.length; i++)
            s += String.fromCharCode(bytes[i]);
        return s;
    }

    function urlHost(url) {
        try { return new URL(url, window.location.href).host; } catch (e) { return null; }
    }

    my.badReplyReason = function(url, status, finalUrl, body) {
        /* return why a reply is not the data we asked for, or null if it looks fine.
         * url: what was requested, status: HTTP status, finalUrl: the URL after redirects (or null),
         * body: the reply or its start (string or ArrayBuffer) */
        if (status===511)
            return "the network requires you to sign in first (HTTP 511)";
        if (status===429)
            return "the server received too many requests from this network (HTTP 429)";
        let path = String(url).split(/[?#]/)[0].toLowerCase();
        if (/\.html?$/.test(path))
            return null; // a web page was requested
        if (finalUrl) {
            // our own files must not come from another server. Other servers (e.g. track hubs) may redirect.
            let reqHost = urlHost(url), gotHost = urlHost(finalUrl);
            if (reqHost && gotHost && reqHost===window.location.host && reqHost!==gotHost)
                return "the request was redirected to another server, "+gotHost;
        }
        let head = textHead(body).replace(/^﻿/, "").trimStart();
        if (head.charAt(0)!=="<")
            return null;
        let isHtml = /^<(!doctype html|html|head|body|meta|title|script|!--)/i.test(head);
        if (!isHtml)
            return null;
        let ok = (status>=200 && status<300) || status===304;
        if (ok)
            return "the server sent a web page instead of the data";
        // error pages of the web server itself (e.g. 404 Not Found) are normal, only captchas are not
        if (cCaptchaRe.test(head))
            return "the server sent a check that you are a human (captcha) instead of the data";
        return null;
    };

    my.showBadReply = function(url, reason) {
        /* a hard error over the whole page, without a close button. Stops all further requests. */
        let first = !my.badReplyStopped;
        my.badReplyStopped = true;
        // the error handlers of the requests would show more alerts behind this one, about files that "do not exist"
        window.alert = function(msg) { console.log("alert suppressed after a bad reply: "+msg); };
        console.error("Bad reply for "+url+": "+reason);
        if (!first || typeof document==="undefined" || !document.body)
            return;
        let host = urlHost(url) || window.location.host;
        let origin = window.location.protocol+"//"+host+"/";
        let esc = function(s) { return String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/'/g, "&#39;"); };
        let div = document.createElement("div");
        div.id = "tpBadReply";
        div.setAttribute("style", "position:fixed; inset:0; z-index:2147483647; background:rgba(0,0,0,0.55); "+
            "display:flex; align-items:center; justify-content:center; font-family:sans-serif");
        div.innerHTML = "<div style='background:#fff; color:#222; max-width:620px; margin:16px; padding:20px 24px; "+
            "border-radius:6px; border-top:6px solid #c00; font-size:14px; line-height:1.45'>"+
            "<div style='font-size:18px; font-weight:bold; margin-bottom:8px'>The data could not be loaded</div>"+
            "<p>The Cell Browser asked for a data file, but "+esc(reason)+". Usually this is one of these:</p>"+
            "<ul style='margin:6px 0 10px 0'><li>a Wi-Fi network (hotel, airport, conference) that wants you to log in or accept its terms</li>"+
            "<li>a check that you are a human (captcha)</li>"+
            "<li>a proxy or firewall of your institution that blocks the download</li></ul>"+
            "<p>Open <a href='"+esc(origin)+"' target='_blank' rel='noopener'>"+esc(origin)+"</a> in a new tab, "+
            "log in or complete the check there, then reload this page. "+
            "If this keeps happening, please send the details below to cells@ucsc.edu.</p>"+
            "<p style='font-size:12px; color:#666; word-break:break-all'>File: "+esc(url)+"</p>"+
            "<button id='tpBadReplyReload' style='font-size:14px; padding:4px 14px'>Reload page</button></div>";
        document.body.appendChild(div);
        document.getElementById("tpBadReplyReload").addEventListener("click", function() { window.location.reload(); });
    };

    my.checkReply = function(url, status, finalUrl, body) {
        /* true if the reply is fine. If not, show the hard error and return false */
        let reason = my.badReplyReason(url, status, finalUrl, body);
        if (reason===null)
            return true;
        my.showBadReply(url, reason);
        return false;
    };

    my.checkXhr = function(xhr, url) {
        /* check a finished XMLHttpRequest, see checkReply */
        let body = null;
        try {
            body = (xhr.responseType==="" || xhr.responseType==="text") ? xhr.responseText : xhr.response;
        } catch (e) { /* no body */ }
        return my.checkReply(url, xhr.status, xhr.responseURL || null, body);
    };

    my.fetch = function(url, opts) {
        /* window.fetch, with the reply checked. A bad reply shows the hard error and rejects the promise. */
        if (my.badReplyStopped)
            return Promise.reject(new Error("stopped after an earlier bad reply from the server"));
        return window.fetch(url, opts).then(function(resp) {
            if (resp.type==="opaque" || resp.type==="opaqueredirect")
                return resp; // no-cors: nothing can be checked
            return resp.clone().arrayBuffer().then(function(buf) {
                if (!my.checkReply(url, resp.status, resp.url || null, buf))
                    throw new Error("bad reply from the server for "+url);
                return resp;
            });
        });
    };

    my.installAjaxCheck = function() {
        /* check every jQuery.ajax reply. jQuery is the central function for those calls, so this covers all of them,
         * also $.getJSON and $.get. Successful replies go through dataFilter, failed ones through ajaxError. */
        if (my.ajaxCheckInstalled || typeof jQuery==="undefined")
            return;
        my.ajaxCheckInstalled = true;
        jQuery.ajaxPrefilter(function(options, origOptions, jqXHR) {
            if (my.badReplyStopped) {
                jqXHR.abort();
                return;
            }
            // keep the XHR, to see where redirects went
            let makeXhr = options.xhr;
            options.xhr = function() {
                let x = makeXhr.call(this);
                options._cbXhr = x;
                return x;
            };
            let origFilter = options.dataFilter;
            options.dataFilter = function(data, type) {
                let x = options._cbXhr;
                if (!my.checkReply(options.url, x ? x.status : 200, x ? x.responseURL : null, data))
                    throw new Error("bad reply from the server for "+options.url); // stops the success callbacks
                return origFilter ? origFilter.call(this, data, type) : data;
            };
            // added here, before the caller's own error handlers, so they see badReplyStopped
            jqXHR.fail(function() {
                if (jqXHR.status!==0) // 0: network error or abort, the caller handles it
                    my.checkReply(options.url, jqXHR.status, null, jqXHR.responseText || "");
            });
        });
    };

    my.absPath = function absPaths(base, rel) {
        /* https://www.geeksforgeeks.org/convert-relative-path-url-to-absolute-path-url-using-javascript/ */
        var st = base.split("/");
        var arr = rel.split("/");
        st.pop(); // ignore the current file name (or no string)
        // (ignore if "base" is the current folder without having slash in trail)
        for (var i = 0; i < arr.length; i++) {
            if (arr[i] == ".")
                continue;
            if (arr[i] == "..")
                st.pop();
            else
                st.push(arr[i]);
        }
        return st.join("/");
    };

    my.joinPaths = function joinPaths(parts, separator) {
    // join paths together, taking care of duplicated /s
      if (parts[0]==="") // ["", "test.txt] should just be test.txt, not /test.txt
          parts.shift();
      return parts.map(function(part) { return part.trim().replace(/(^[\/]*|[\/]*$)/g, ''); }).join(separator || '/');
    };

    // Web root of the data files, set from the "dataRoot" key in cb.conf (see
    // loadClientConf in cellBrowser.js). Empty = data sits next to the code,
    // which is the normal single-directory install.
    my.dataRoot = "";

    my.setDataRoot = function setDataRoot(root) {
    /* Serve the data from somewhere other than the directory the code was
     * loaded from. Accepts an absolute URL ("https://cells.ucsc.edu") for a
     * code-only sandbox pointing at a shared data host, or a server-absolute
     * path ("/cells-data") for another directory on the same server. A bare
     * "/" is treated as unset. */
        root = (root || "").trim().replace(/\/+$/, "");
        // A server-absolute path is expanded to a full URL right here, so that
        // dataRoot is only ever "" or scheme+host+path. Everything downstream
        // feeds it to joinPaths(), which strips a leading slash and would
        // silently turn "/cells-data/ds" back into a page-relative path.
        if (root.charAt(0) === "/" && typeof window !== "undefined")
            root = window.location.origin + root;
        my.dataRoot = root;
    };

    my.dataUrl = function dataUrl(parts) {
    /* joinPaths(), but rooted at dataRoot. Use this for every file that lives
     * in the data tree (dataset dirs, search.json, genes/, downloads/) so that
     * a sandbox with only index.html + js/ can read a shared data directory.
     * Do NOT use it for the code's own files (js, css, cb.conf itself).
     * With no dataRoot set this behaves exactly like joinPaths(). */
        if (typeof parts === "string")
            parts = [parts];
        var rel = my.joinPaths(parts);
        if (my.dataRoot === "")
            return rel;
        // not joinPaths() here: it strips the leading slash, which would turn a
        // server-absolute dataRoot ("/cells-data") into a relative path
        return (rel === "") ? my.dataRoot+"/" : my.dataRoot+"/"+rel;
    };

    my.absDataUrl = function absDataUrl(parts) {
    /* dataUrl(), but always fully qualified with scheme and host. Needed when
     * the URL is handed to another server to fetch, e.g. a hub.txt passed to
     * hgTracks, which cannot resolve a path relative to this page. */
        var url = my.dataUrl(parts);
        var origin, rel;
        var m = url.match(/^(https?:\/\/[^\/]+)\/?(.*)$/);
        if (m) {
            origin = m[1];
            rel = m[2];
        } else if (url.charAt(0) === "/") {
            origin = window.location.origin;
            rel = url.substring(1);
        } else {
            // relative to the page: pathname only, so a "?" or "#" on the
            // current URL cannot end up inside the path we hand out
            return my.absPath(window.location.origin + window.location.pathname, url);
        }
        // always finish through absPath: dataset settings such as hubUrl are
        // written relative to the dataset dir ("../hubs/x/hub.txt"), and the
        // ".." has to be resolved here rather than shipped to the other server
        return my.absPath(origin + "/", rel);
    };

    my.dumpObj = function (o) {
    /* for debugging */
        if(DEBUG) console.log(JSON.stringify(o));
    };

    my.keys = function(o, isInt) {
    /* return all keys of object as an array */
        var allKeys = [];
        if (isInt)
            for(var k in o) allKeys.push(parseInt(k));
        else
            for(var j in o) allKeys.push(j);
        return allKeys;
    };

    my.parseRange = function(chromPos) {
        /* parse a string of the format chrom:start-end and return as obj with chrom, start, end
         * Tolerates commas and knows about "k" and "m" suffixes".
         * */
        if (!chromPos.match(/[a-zA-Z0-9_-]+:[0-9,km]+-[0-9,km]+/))
            return null;
        var chromPosArr = chromPos.split(":");
        var chrom = chromPosArr[0];
        var startEnd = chromPosArr[1].split("-");
        var startStr = startEnd[0];
        var endStr = startEnd[1];
        startStr = startStr.replace(",", "").replace("k", "000").replace("m", "000000");
        endStr = endStr.replace(",", "").replace("k", "000").replace("m", "000000");

        var ret = {};
        ret.chrom = chrom;
        ret.start = parseInt(startStr);
        ret.end = parseInt(endStr);
        return ret;
    }

    my.rangeToStr = function (o) {
        /* convert a range object back to a string */
        return o.chrom+":"+o.start+"-"+o.end;
    }

    my.rangesToChunks = function(ranges) {
        /* given an array of [start, end, name], put adjacent elements into separate arrays
         * called chunks, e.g. [  [ [1, 10, "name1"], [10, 20, "name2"] ], [ [30, 40, "name3"] ] ] */
        let chunks = [];
        let chunk = [ranges[0]];
        for (let i=1; i < ranges.length; i++) {
            let left = ranges[i-1];
            let right = ranges[i];
            if (left[1] === right[0])
                chunk.push(right)
            else {
                chunks.push(chunk);
                chunk = [right];
            }
        }
        chunks.push(chunk);
        return chunks;
    }

    my.loadJson = function(url, onSuccess, silent) {
    /* load json file from url and run onSuccess when done. Alert if it doesn't work. */
        var req = jQuery.ajax({
            "url" : url,
            type : "GET",
            dataType : "json",
            //mimeType : 'text/plain; charset=x-user-defined', // for local files, avoids errors
            success: function(data) {
                onSuccess(data);
            },
            error : function() {
                if (my.badReplyStopped)
                    return; // the hard error is already shown, do not continue with no data
                if (!silent) {
                    if (url.search("dataset.json")>-1)
                        alert("Could not find a dataset at "+url+". If you are sure that the link is correct, please "+
                            "contact the administrator of this server, "+
                            "or cells@ucsc.edu if this is running at UCSC. ");
                    else
                        alert("Could not load "+url);
                }
                onSuccess(null);
            }
        });
    };

    my.loadFile = function(url, arrType, onDone, onProgress, otherInfo, start, end, onError) {
        /* load text or binary file with HTTP GET into fileData variable and call function
         * onDone(fileData, otherInfo) when done.
         * convert the data to arrType. arrType can be either a class like
         * Uint8Array or the value 'string', for normal text or 'comprText'
         * for gzip'ed string.  To switch off type casting, set arrType=null
         *
         * optional: byte range request for start-end (0-based, inclusive).
         * optional: onError(message) is called if the file could not be loaded, e.g. when the
         * network connection dropped. Without it, an alert is shown.
         * */
        if (my.badReplyStopped)
            return;
        var oReq = new XMLHttpRequest();
        oReq.open("GET", url, true);

        if (arrType==="string")
            oReq.responseType = "text";
        else
            oReq.responseType = "arraybuffer";

        oReq.onload = cbUtil.onDoneBinaryData;
        oReq.onprogress = onProgress;
        oReq.onerror = function(e) {
            if (onError) {
                onError("the network connection failed while loading "+url);
                return;
            }
            // Github rejects accept-encoding: headers coming from Firefox at the moment.
            alert("Could not load file "+url+". If this is Firefox and running on Github, please contact us.");
        };
        oReq.onabort = function(e) {
            if (onError)
                onError("the download of "+url+" was interrupted");
        };
        oReq._onError = onError; // keep this for the callback
        oReq._onDone = onDone; // keep this for the callback
        oReq._otherInfo = otherInfo; // keep this for the callback
        oReq._arrType = arrType; // keep this for the callback casting
        oReq._url = url; // keep this for the callback error messages
        if (start!==undefined) {
            oReq.setRequestHeader('Range', "bytes="+start+"-"+end); // the bytes (incl.) you request
            oReq._start = start;
            oReq._end = end;
        }
        oReq.send(null);
    };

    my.parseTsvBuffer = function(buf, onDone, onError, papaOpts) {
        /* parse a tab-separated file from an ArrayBuffer, gzipped or not, with Papa. onDone(results), results.data
         * is an array of rows. A .gz can arrive already uncompressed, so look at the bytes, not the file name. */
        let bytes = new Uint8Array(buf);
        try {
            if (bytes.length > 1 && bytes[0]===0x1f && bytes[1]===0x8b)
                bytes = pako.ungzip(bytes);
        } catch (e) {
            if (onError) onError("could not uncompress: "+e);
            return;
        }
        let text = new TextDecoder("utf-8").decode(bytes);
        let opts = {
            delimiter: "\t",
            complete: function(results) { onDone(results); },
            error: function(err) { if (onError) onError(String(err)); }
        };
        for (let k in (papaOpts || {}))
            opts[k] = papaOpts[k];
        Papa.parse(text, opts);
    };

    my.loadTsvUrl = function(fullUrl, onDone, onError, papaOpts) {
        /* load a .tsv or .tsv.gz file and parse it. onDone(results), onError(message, httpStatus). */
        if (my.badReplyStopped)
            return;
        let req = new XMLHttpRequest();
        req.addEventListener("load", function() {
            if (!my.checkXhr(req, fullUrl))
                return;
            if (req.status===404 || req.status===0 || req.status>=400) {
                if (onError) onError("HTTP status "+req.status, req.status);
                return;
            }
            try {
                my.parseTsvBuffer(req.response, onDone, function(msg) { if (onError) onError(msg, req.status); }, papaOpts);
            } catch (e) {
                if (onError) onError("could not parse: "+e, req.status);
                else throw e;
            }
        });
        req.addEventListener("error", function() { if (onError) onError("network error", 0); });
        req.addEventListener("abort", function() { if (onError) onError("request aborted", 0); });
        req.addEventListener("timeout", function() { if (onError) onError("timeout", 0); });
        req.open('GET', fullUrl, true);
        req.timeout = 120000;
        req.responseType = "arraybuffer";
        req.send();
    };

    my.loadTsvFile = function(url, onDone, addInfo) {
    /* load a tsv file relative to baseUrl and call a function when done */
        my.loadTsvUrl(url, function(results) {
            onDone(results, url, addInfo);
        }, function(msg) {
            if (addInfo!==undefined)
                alert("could not load "+url+": "+msg);
        }, {skipEmptyLines: true, fastMode: true});
    };

    my.onDoneBinaryData = function(oEvent) {
        /* called when binary file has been loaded. */
        var url = this._url;
        if (!my.checkXhr(this, url))
            return;
        // 200 = OK, 206 = Partial Content OK
        if (this.status !== 200 && this.status !== 206) {
            if (this._onError)
                this._onError("the web server returned error "+this.status+" "+this.statusText+" for "+url);
            else
                alert("Could not load "+url+", error " + oEvent.statusText);
            return;
        }

        var binData = this.response;

        if (!binData) {
            if (this._onError)
                this._onError("the web server sent no data for "+url);
            else
                alert("internal error when loading "+url+": no reponse from server?");
            return;
        }

        // if the user wants only a byte range...
        if (this._start!==undefined) {
            // check if the expected length is OK. Some webservers don't support byte range
            // requests.
            var expLength = this._end-this._start+1; // byte range is inclusive

            var dataLen = binData.byteLength;
            if (!dataLen)
                dataLen = new Blob([binData]).size;;

            if (dataLen < expLength-1) // Yes, the -1 does not make sense. 
                // This happens only with https://cells-beta.gi.ucsc.edu/?ds=engraftable-hsc+adt
                // and I have no idea why.
                alert("internal error cbData.js: data received from web server is too short. Expected data size was "+exprLength+
                        " but received "+dataLen+" bytes. URL: "+url+
                        "Does the HTTP server really support byte range requests? You probably will have to contact us to "+
                        " narrow down this problem.");

            if (dataLen > expLength) {
                if(DEBUG) console.log("Webserver does not support byte range requests, working around it, but this may be slow");
                if (dataLen>30000000 && !my.byteRangeWarningShown) {
                    alert("The webserver of this site does not support byte-range requests. " +
                        "While the cell browser may work to some extent, it will " +
                        " be slower and use more memory than normal. Please contact the administrator who setup this cell browser.");
                    my.byteRangeWarningShown = true;
                    }

                if (this._arrType) {
                    if (this._arrType==="string")
                        // for strings, it's easy to grab a part of it
                        binData = binData.substring(this._start, this._end);
                    else {
                        // it's a bit harder if the data is a buffer
                        binData = new Uint8Array(binData); // buffers don't support slicing, so cast to array first
                        binData = binData.slice(this._start, this._end).buffer; // slice does not include the end
                    }
                }
            }
        }

        if (this._arrType) {
            if (this._arrType==="comprText") {
                var arr = pako.ungzip(binData);
                // https://stackoverflow.com/questions/6965107/converting-between-strings-and-arraybuffers
                // convert byte array to strin
                // I used the apply() function originally, that's more compatible, but leads to a
                // stack overflow in bigger datasets
                //binData = String.fromCharCode.apply(null, arr);
                var dec = new TextDecoder("utf-8");
                binData = dec.decode(arr);
            }
            else if (this._arrType!=="string") {
                // For URLs ending in .gz (e.g. coords.bin.gz), we may receive either
                // the raw gzip stream (typical with Apache, since .gz is not re-compressed)
                // or auto-decompressed bytes (if the server set Content-Encoding: gzip).
                // Detect the gzip magic header (0x1f 0x8b) to handle both cases.
                var urlPath = this._url.split("?")[0];
                if (urlPath.endsWith(".gz")) {
                    var bytes = new Uint8Array(binData);
                    if (bytes.length >= 2 && bytes[0] === 0x1f && bytes[1] === 0x8b) {
                        // pako returns a Uint8Array that may be a view into a
                        // larger pre-allocated pool, so .buffer can be longer
                        // than the actual data and not a multiple of 4. Slice
                        // out exactly the decompressed bytes into a fresh
                        // ArrayBuffer before constructing the typed array.
                        var ungz = pako.ungzip(bytes);
                        binData = ungz.buffer.slice(ungz.byteOffset, ungz.byteOffset + ungz.byteLength);
                    }
                }
                binData = new this._arrType(binData);
            }
        }

        this._onDone(binData, this._otherInfo);
    };

    my.searchKeys = function(geneIdx, searchStr)  {
        /* search the keys of an object for matches. Uses a strategy adapted for gene identifers and symbols:
         * - ignore case
         * - prefix search
         * - if not match, try suffix search
         * returns an array of all objects for those keys. */
        searchStr = searchStr.toLowerCase();
        var foundGenes = [];

        for (var name in geneIdx)
            if (name.startsWith(searchStr))
                foundGenes.push(geneIdx[name]);

        // try a suffix search if the prefix search did not work
        // This is so people can enter just the last few digits of the ENSG IDS
        if (foundGenes.length===0) {
            for (var name in geneIdx)
                if (name.endsWith(searchStr))
                    foundGenes.push(geneIdx[name]);
        }
        return foundGenes;
    }

    my.makeType = function(typeStr) {
        /* given a string, return the correct type array for it */
        typeStr = typeStr.toLowerCase();
        if ((typeStr==="double" || typeStr==="float64"))
            return Float64Array;
        if ((typeStr==="float" || typeStr==="float32"))
            return Float32Array;
        else if (typeStr==="int32")
            return Int32Array;
        else if (typeStr==="uint32" || typeStr==="dword")
            return Uint32Array;
        else if (typeStr==="uint16" || typeStr==="word")
            return Uint16Array;
        else if (typeStr==="uint8" || typeStr==="byte")
            return Uint8Array;
        else
            alert("Not a valid array type: "+typeStr);
            return null;
    };

    my.findObjWhereEq = function(objArr, keyName, searchName) {
        // given a list of objects, return the one where keyName==searchName
        var found = null;
        for (var i = 0; i < objArr.length; i++) {
            var el = objArr[i];
            if (el[keyName]===searchName) {
                found = el;
                break;
            }
        }
        return found;
    };

    my.findIdxWhereEq = function(objArr, keyName, searchName) {
        // given a list of objects, return the index where keyName==searchName
        var found = null;
        for (var i = 0; i < objArr.length; i++) {
            var el = objArr[i];
            if (el[keyName]===searchName) {
                found = i;
                break;
            }
        }
        return found;
    };

    my.arrAdd = function (a, b) {
        /* add array b to array a, modifying a in place. Return a. */
        if (a.length !== b.length)
            alert("cbUtil.arrAdd: input arrays must have same size");
        for (var i=0; i < a.length; i++)
            a[i] = a[i]+b[i];
        return a;
    };

    my.arrAddMult = function (a, bArrs) {
        /* add all arrays in bArrs to array a, modifying a in place. Return a. */
        for (var bi=0; bi < bArrs.length; bi++) {
            var a = cbUtil.arrAdd(a, bArrs[bi]);
        }
        return a;
    };

    my.arrSub = function (a, b) {
        /* substract array b from array a, modifying a in place. Return a. */
        if (a.length !== b.length)
            alert("cbUtil.arrAdd: input arrays must have same size");
        for (var i=0; i < a.length; i++)
            a[i] = a[i]-b[i];
        return a;
    };

    my.arrSubMult = function (a, bArrs) {
        /* substract all arrays in bArrs from array a, modifying a in place. Return a. */
        for (var bi=0; bi < bArrs.length; bi++) {
            var a = cbUtil.arrSub(a, bArrs[bi]);
        }
        return a;
    };

    my.arrMinMax = function (a) {
        /* return [min, max] of array */
        let min = a[0], max = a[0];

        for (let i = 1; i < a.length; i++) {
            let value = a[i]
            min = (value < min) ? value : min
            max = (value > max) ? value : max
        }

        return [min, max]
    }

    my.baReadBigOffset = function(ba, o) {
    /* given a byte array, return the unsigned long long int (little endian), so eight bytes, at offset o */
        var offset = ba[o] |  ba[o+1] << 8 | ba[o+2] << 16 | ba[o+3] << 24 | ba[o+4] << 32 | ba[o+5] << 40 | ba[o+6] << 48 | ba[o+7] << 56;
        return offset;
    };

    my.baReadOffset = function(ba, o) {
    /* given a byte array, return the unsigned long int (little endian), so four bytes, at offset o */
        var offset = ba[o] |  ba[o+1] << 8 | ba[o+2] << 16 | ba[o+3] << 24;
        return offset;
    };

    my.baReadUint16 = function(ba, o) {
    /* read 16 bits, little endian, from byte array */
        var num = ba[o] | ba[o+1] << 16;
        return num;
    };


    return my;
}());


function CbDbFile(url) {
    // a class that loads all data from binary files loading for the cell browser:
    // loading coordinates, loading meta data, resolve sample names to sample
    // indices, resolve sample indices to sample names load meta for a given
    // cell index
    var self = this; // this has two conflicting meanings in javascript.
    // To make it a little more readble, we use 'self' to refer to object variables and 'this' to refer to the calling object

    const DEBUG = false;

    // name identifies the dataset (cart keys, URL "ds" argument, API calls) and
    // is always the plain dataset path. url is where its files are fetched from
    // and picks up the cb.conf dataRoot prefix, if one is set. Every data file
    // below is built from self.url, so this is the single place that redirects
    // per-dataset loads to another server or directory.
    self.name = url;
    self.url = cbUtil.dataUrl(url);

    self.exprBinCount = 10;

    // for quick gene name searching
    self.geneSyns = null; // array of [geneSynonymLowercase, geneId]

    // for normal gene mode
    self.geneOffsets = null; // object with geneId -> [offset in file, data size in bytes] 

    // for ATAC mode
    self.peakOffsets = null; // object with chrom -> list of [chromStart, chromEnd, offset in file, data size in bytes]
    self.geneLocs = null // gene locations as chrom -> list of [start, end, strand, geneId|sym (string) ] 
    self.geneToTss = null; // object with geneId -> [chrom, chromStart, index into geneLocs[chrom]

    self.exprCache = {}; // cached compressed expression arrays

    self.metaCache = {}; // cached compressed meta arrays

    self.quickExpr = {}; // uncompressed expression arrays
    self.allMeta = {};   // uncompressed meta arrays

    // special values representing NaN in data arrays, must match same variables in cellBrowser.py
    var FLOATNAN = Number.NEGATIVE_INFINITY; // NaN and sorting does not work. we want NaN always to be first, so encode as -inf

    this.conf = null;


    this.loadConfig = function(onDone, md5) {
    /* load config and gene offsets from URL and call func when done */

        var doneCount = 0;
        var matrixIndex = null;

        function gotOneFile() {
            doneCount++;
            if (doneCount===2) {
                if (self.conf.atacSearch) {
                    self.peakOffsets = matrixIndex;
                    self.indexGenesAtac();
                } else {
                    self.geneOffsets = matrixIndex;
                    self.indexGenes();
                }
                onDone(self.name);
            }
        }

        function gotMatrix(data) {
            matrixIndex = data; 
            gotOneFile();
        }

        // load config and call onDone
        var dsUrl = cbUtil.joinPaths([this.url, "dataset.json"]);
        // deactivate the cache - this is a small file that users typically change often
        if (!md5)
           dsUrl = dsUrl+"?"+Math.floor(Math.random()*100000000);
        else
           dsUrl = dsUrl+"?"+md5;
        cbUtil.loadJson(dsUrl, function(data) { self.conf = data; gotOneFile();});

        if (self.name!='') {
            // start loading gene offsets in the background now, because this takes a while
            var osUrl = cbUtil.joinPaths([this.url, "exprMatrix.json"]);
            if (md5) osUrl += "?" + md5;
            cbUtil.loadJson(osUrl, gotMatrix, true);
        } else {
            gotOneFile();
        }
    };

    this.loadBackgroundImage = function(url, onDone, imgIdx, imgCount, onProgress) {
        /* load the background image from URL, then call onDone() */
        var image = new Image();
        image.onload = function() { 
            if(DEBUG) console.log("Done loading image "+url);
            onDone(image)
            if (imgIdx==imgCount-1) {
                var pe = new ProgressEvent("loadEnd");
                pe.text = "";
                onProgress(pe);
            }
        };

        if(DEBUG) console.log("Start loading image "+url);
        image.src = url;
        if (imgIdx==0) {
            var pe = new ProgressEvent("loadStart");
            pe.text = "High-res background image loading...";
            onProgress(pe);
        }
    }

    this.findCoordIdx = function(name) {
        /* given coord label return its index */
        let coords = self.conf.coords;
        for (let i=0; i<coords.length; i++) {
            if (coords[i].shortLabel===name)
                return i;
        }
    }

    this.loadCoords = function(coordIdx, onDone, onSpatialDone, onProgress) {
    /* load coordinates from URL and call onDone(array of (x,y), coordInfoObj, labelMids) when done */
        var i = 0;
        var binData = null;
        var meta = null;
        var labelMids; // null means: no json file found

        if (self.conf.coords.length===0) // heatmap-only datasets have no coords defined
            return;

        var coordInfo = self.conf.coords[coordIdx];
        if (coordInfo===null) {
           alert("Could not find coordinates with name "+this.coordName);
           return;
        }

        let hasSpatial = coordInfo.images || self.conf.spatial;

        //if (hasSpatial && coordInfo.aspectRatio===undefined)  // patch up old datasets
            //coordInfo.aspectRatio = 1.0

        function binDone(data, other) {
            binData = data;
            meta = other;
            if (labelMids!==undefined)
                onDone(binData, meta, labelMids);
        }

        function jsonDone(data) {
            labelMids = data;
            if (binData!==null)
                onDone(binData, meta, labelMids);
        }

        if (self.conf.coords.length===0 || self.conf.coords===undefined) {
            alert("There are no coordinates defined in the dataset.json config file. Please add at least one coordinates file to cellbrowser.conf and run cbBuild again with the same html output directory.")
            return;
        }

        if (hasSpatial) {
           var spatials = coordInfo.images;
               if (!spatials)// older placement of the object
                   spatials = self.conf.spatial; //now spatial settings must be on the coords to support multi-coord datasets
           for (var i = 0; i < spatials.length; i++) {
               var spatial = spatials[i];
               var jpgUrl = cbUtil.joinPaths([self.url, spatial.file]) +"?"+self.conf.md5;
               if (spatial.md5)
                   jpgUrl += "?"+spatial.md5;
               self.loadBackgroundImage(jpgUrl, onSpatialDone, i, spatials.length, onProgress)
            }
        }

        // coords.bin was renamed to coords.bin.gz in cbBuild — see coordInfo.gzip in dataset.json.
        // Old datasets without the gzip flag continue to serve the uncompressed coords.bin.
        var binFname = coordInfo.gzip ? "coords.bin.gz" : "coords.bin";
        var binUrl = cbUtil.joinPaths([self.url, "coords", coordInfo.name, binFname]);
        if (coordInfo.md5)
            binUrl += "?"+coordInfo.md5;
        var arrType = cbUtil.makeType(coordInfo.type || "float64");
        cbUtil.loadFile(binUrl, arrType, binDone, onProgress, coordInfo);

        var jsonUrl = cbUtil.joinPaths([self.url, "coords", coordInfo.name, "clusterLabels.json"]);
        if (coordInfo.labelMd5)
            jsonUrl += "?"+coordInfo.labelMd5
        cbUtil.loadJson(jsonUrl, jsonDone, true);
    };

    function decodeOutlineSteps(data, pos, total) {
        /* decode the x,y steps written by encodeOutlineSteps() in cellbrowser.py, starting at byte pos of the
         * Uint8Array data: one int8 per step, or the escape -128 followed by an x,y pair as little-endian int16.
         * Returns an Int16Array with 2*total values. */
        const steps = new Int16Array(2*total);
        for (let k = 0; k < 2*total; k += 2) {
            const b = data[pos++];
            if (b===128) {
                steps[k] = (data[pos] | (data[pos+1] << 8)) << 16 >> 16;
                steps[k+1] = (data[pos+2] | (data[pos+3] << 8)) << 16 >> 16;
                pos += 4;
            } else {
                steps[k] = b << 24 >> 24;
                steps[k+1] = data[pos++] << 24 >> 24;
            }
        }
        return steps;
    }

    function makeOutlineSet(cells, counts, steps, scale) {
        /* return a set of cell outlines: cells has the cell indexes (null = all cells, in order), counts the number
         * of points per cell, starts the index of each cell's first step in steps, steps the x,y steps in units of
         * scale: the first from the cell's coordinate, the others from the point before. */
        const starts = new Uint32Array(counts.length);
        let total = 0;
        for (let i = 0; i < counts.length; i++) {
            starts[i] = total;
            total += counts[i];
        }
        return {cells, counts, starts, steps, scale, total};
    }

    this.loadOutlines = function(coordInfo, onDone, onError) {
        /* load the cell outlines of a layout that are all in one file, written by writeOutlines() in
         * cellbrowser.py, and call onDone(outlineSet), see makeOutlineSet(). Loaded once per layout. */
        if (!self.outlineCache)
            self.outlineCache = {};
        const cached = self.outlineCache[coordInfo.name];
        if (cached) {
            onDone(cached);
            return;
        }
        const cellCount = self.conf.sampleCount;
        var url = cbUtil.joinPaths([self.url, "coords", coordInfo.name, "outlines.bin.gz"]);
        if (coordInfo.outlines.md5)
            url += "?"+coordInfo.outlines.md5;
        cbUtil.loadFile(url, Uint8Array, function(data) {
            const countBytes = Math.ceil(cellCount / 4) * 4;
            const counts = data.subarray(0, cellCount);
            let total = 0;
            for (let i = 0; i < cellCount; i++)
                total += counts[i];
            const outlines = makeOutlineSet(null, counts, decodeOutlineSteps(data, countBytes, total), coordInfo.outlines.scale);
            self.outlineCache[coordInfo.name] = outlines;
            onDone(outlines);
        }, undefined, undefined, undefined, undefined, onError);
    };

    this.loadOutlineIndex = function(coordInfo, onDone) {
        /* load the tile index of a layout with tiled cell outlines, see writeOutlineTiles() in cellbrowser.py, and
         * call onDone(index). Loaded once per layout. */
        if (!self.outlineIndexes)
            self.outlineIndexes = {};
        const cached = self.outlineIndexes[coordInfo.name];
        if (cached) {
            onDone(cached);
            return;
        }
        var url = cbUtil.joinPaths([self.url, "coords", coordInfo.name, "outlines.json"]);
        if (coordInfo.outlines.indexMd5)
            url += "?"+coordInfo.outlines.indexMd5;
        cbUtil.loadJson(url, function(index) {
            self.outlineIndexes[coordInfo.name] = index;
            onDone(index);
        });
    };

    this.loadOutlineTiles = function(coordInfo, index, tileIdxs, onTile, onError) {
        /* load tiles of cell outlines with byte range requests and call onTile(tileIdx, outlineSet) for each, see
         * makeOutlineSet(). Tiles next to each other in the file, e.g. in one row of the view, are loaded with
         * a single request. Each tile is gzipped on its own. Loaded tiles are kept, e.g. for the other panels. */
        if (!self.outlineTileCache)
            self.outlineTileCache = {};
        if (!self.outlineTileCache[coordInfo.name])
            self.outlineTileCache[coordInfo.name] = new Map();
        const cache = self.outlineTileCache[coordInfo.name];
        const toLoad = [];
        for (const tileIdx of tileIdxs) {
            if (cache.has(tileIdx))
                onTile(tileIdx, cache.get(tileIdx));
            else
                toLoad.push(tileIdx);
        }
        var url = cbUtil.joinPaths([self.url, "coords", coordInfo.name, "outlines.bin"]);
        if (coordInfo.outlines.md5)
            url += "?"+coordInfo.outlines.md5;
        const sorted = toLoad.sort((a, b) => index.tiles[a][0] - index.tiles[b][0]);
        let group = [];
        function loadGroup(group) {
            const start = index.tiles[group[0]][0];
            const last = index.tiles[group[group.length-1]];
            cbUtil.loadFile(url, Uint8Array, function(data) {
                for (const tileIdx of group) {
                    const [offset, length] = index.tiles[tileIdx];
                    const raw = pako.ungzip(data.subarray(offset - start, offset - start + length));
                    const view = new DataView(raw.buffer, raw.byteOffset, raw.byteLength);
                    const n = view.getUint32(0, true);
                    const cells = new Uint32Array(n);
                    for (let i = 0; i < n; i++)
                        cells[i] = view.getUint32(4 + 4*i, true);
                    const counts = raw.slice(4 + 4*n, 4 + 5*n);
                    let total = 0;
                    for (let i = 0; i < n; i++)
                        total += counts[i];
                    const stepPos = 4 + 4*n + Math.ceil(n / 4) * 4;
                    const set = makeOutlineSet(cells, counts, decodeOutlineSteps(raw, stepPos, total), coordInfo.outlines.scale);
                    set.tileIdx = tileIdx;
                    cache.set(tileIdx, set);
                    onTile(tileIdx, set);
                }
            }, undefined, undefined, start, last[0] + last[1] - 1, onError);
        }
        for (const tileIdx of sorted) {
            if (group.length!==0) {
                const prev = index.tiles[group[group.length-1]];
                if (prev[0] + prev[1] !== index.tiles[tileIdx][0]) {
                    loadGroup(group);
                    group = [];
                }
            }
            group.push(tileIdx);
        }
        if (group.length!==0)
            loadGroup(group);
    };

    this.loadTraces = function(onTracesDone) {
        /* load the trace file, add to self.traces and call onDone */
        function onFileDone(res) {
            self.traces = res;
            onTracesDone(self.traces);
        }
        var fileUrl = cbUtil.joinPaths([self.url, "traces.json"]);
        if (self.conf.md5) fileUrl += "?" + self.conf.md5;
        cbUtil.loadJson(fileUrl, onFileDone, true);
    };

    this.getDefaultColorField = function() {
        /* return the meta field to colors on */
        if (self.conf.clusterField)
            return self.conf.clusterField; // just for backwards-compat. with old datasets
        else
            return self.conf.defColorField;
    };

    this.findMetaInfo= function(findName) {
        /* return meta info field with name, add 'metaIndex' attribute  */
        var metaFieldInfo = self.conf.metaFields;
        for (var i = 0; i < metaFieldInfo.length; i++) {
            var metaInfo = metaFieldInfo[i];
            if (metaInfo.name===findName || metaInfo.label===findName) {
                metaInfo.index = i;
                return metaInfo;
            }
        }
        return null;
    }

    this.fieldNameToIndex = function(fieldName) {
        /* given a meta field name, return its meta table index or null */
        var idx = cbUtil.findIdxWhereEq(self.conf.metaFields, "name", fieldName);
        if (idx===null)
            idx = cbUtil.findIdxWhereEq(self.conf.metaFields, "label", fieldName);
        return idx;
    };

    this._startMetaLoad = function(metaInfo, arrType, onMetaDone, onProgress, extraInfo, onError) {
        /* start the loading of a meta data file and call onMetaDone when ready */
        var fieldName = metaInfo.name;
        var binUrl = cbUtil.joinPaths([self.url, "metaFields", fieldName+".bin.gz"]);
        if (metaInfo.md5)
            binUrl += "?"+metaInfo.md5;
        cbUtil.loadFile(binUrl, arrType,
                onMetaDone,
                onProgress, metaInfo, undefined, undefined, onError);
    }

    this.loadMetaVec = function(metaInfo, onDone, onProgress, otherInfo, strategy, onError) {
    /* get an array of numbers, one per cell, that reflect the meta field contents
     * and an object with some info about the field. call onDone(arr, metaInfo) when done.
     * optional: onError(message) is called if the file could not be loaded.
     * Keep all compressed arrays in metaCache;
     * Numerical meta data (int/float) is discretized, binning info is written to metaInfo.binInfo
     * and the original data is added to metaInfo.origVals
     * */

        function onMetaDone(comprBytes, metaInfo) {
            self.metaCache[metaInfo.name] = comprBytes;

            if (metaInfo.type==="uniqueString") {
                var bytes = pako.ungzip(comprBytes);
                var strings = String.fromCharCode.apply(String, bytes).split("\n");
                let valCounts = [];
                let arr = [];
                let arrIdx = 0;
                let shortLabels = []; // this wastes RAM... shortLabels always was a bad idea
                for (let s of strings) {
                    valCounts.push( [s, 1] );
                    shortLabels.push(s);
                    arr.push(arrIdx);
                    arrIdx++;
                }
                metaInfo.valCounts = valCounts;
                metaInfo.ui = {};
                metaInfo.ui.shortLabels = shortLabels;
                onDone(arr, metaInfo, otherInfo);
                return;
            }

            var ArrType = cbUtil.makeType(metaInfo.arrType);

            var bytes = comprBytes; // some Apache/InternetBrowser combinations silently uncompress
            var comprView = new Uint8Array(comprBytes);
            // magic bytes of gzip are 1f, 8b, and we assume little endianess
            if (comprView[0]===0x1f && comprView[1]===0x8b) {
                try {
                    bytes = pako.ungzip(comprBytes);
                }
                catch(err) {
                    alert("Error when decompressing a file. This has to do with your Apache config or your "+
                             " internet browser and incorrect compresssion http headers. "+
                             "Please contact cells@ucsc.edu, we can help you solve this. "+err);
                }
            }

            var buffer = bytes.buffer;
            var arr = new ArrType(buffer);
            if (metaInfo.arrType==="float32") {
                // numeric arrays have to be binned on the client. They are always floats.
                if(DEBUG) console.time("discretize "+metaInfo.name);
                var discRes;

                if (strategy==="range")
                    discRes = discretizeArray_binSize(arr, self.exprBinCount, FLOATNAN);
                else
                    discRes = discretizeArray(arr, self.exprBinCount, FLOATNAN);

                if(DEBUG) console.timeEnd("discretize "+metaInfo.name);
                metaInfo.origVals = arr; // keep original values, so we can later query for them
                arr = discRes.dArr;
                metaInfo.binInfo = discRes.binInfo;
                //metaInfo.valCounts = binInfoToValCounts(discRes.binInfo);
            }
            onDone(arr, metaInfo, otherInfo);
        }

        //var metaInfo = self.conf.metaFields[fieldIdx];
        //if(DEBUG) console.log(metaInfo);

        if ((self.allMeta!==undefined) && (metaInfo.name in self.allMeta)) {
            if(DEBUG) console.log("Found in uncompressed cache");
            onDone(self.allMeta[metaInfo.name], metaInfo, otherInfo);
            return;
        }
        else if ((self.metaCache!==undefined) && (metaInfo.name in self.metaCache)) {
            if(DEBUG) console.log("Found in compressed cache");
            onMetaDone(self.metaCache[metaInfo.name], metaInfo);
            return;
        }
        else {
            self._startMetaLoad(metaInfo, null, onMetaDone, onProgress, metaInfo, onError);
            return;
        }
    };

    function sortArrOfArr(arr, j) {
        /* sort an array of arrays by the j-th element */
        arr.sort(function(a, b) {
            return a[j] > b[j] ? 1 : -1;
            });
    }

    function arrToEnum(arr, counts) {
        /* given an array of numbers, count how often each number appears.
         * return an obj with two keys:
         * - dArr is the new array with the index of each value
         * - binInfo is an array with for each index a tuple of (value, value, count)
         */
        // replace values in array with their enum-index
        // -> make a mapping value -> bin
        var valToBin = {};
        sortArrOfArr(counts, 0); // sort by value
        for (var i=0; i<counts.length; i++) {
            var val = counts[i][0];
            valToBin[val] = i;
        }

        // apply the mapping
        var dArr = new Uint8Array(arr.length);
        for (let i=0; i<arr.length; i++) {
            dArr[i] = valToBin[arr[i]];
        }

        var binInfo = [];
        for (let i=0; i < counts.length; i++) {
            let val = parseFloat(counts[i][0]);
            var count = counts[i][1];
            binInfo.push([val, val, count]);
        }

        var ret = {"dArr":dArr, "binInfo":binInfo};
        return ret;
    }

    function findBins(numVals, bin0Val, breakVals) {
    /*
    Discretize an array of expression values.

    Find the bin index for the break defined by breakVals for every value in numVals.
    The comparison uses "<=" ("left"). Also returns an array with the count for every bin.
    */

        var dArr = new Uint8Array(numVals.length);
        var binCounts = new Uint32Array(breakVals.length+1); // bin0 is a special bin, so +1

        for (var i=0; i<numVals.length; i++) {
            var val = numVals[i];
            var binIdx = 0;
            if (val!==bin0Val)
                binIdx = smoolakBS_left(breakVals, numVals[i])+1; // bin0 is reserved, so +1
            dArr[i] = binIdx;
            binCounts[binIdx]++;
        }
        return {"dArr":dArr, "binCounts":binCounts};
    }

    function findBins_meta(numVals, breakVals, nanValue) {
    /*
    Discretize an array of any numbers. See findBins_expr
    Put into bins an array of numbers, some of which may be NaN, given the breaks.
    bin0 is reserved for NaN.
    NaN is encoded in numVals as nanValues, which has to smaller than any other value.

    Find the bin index for the break defined by breakVals for every value in numVals.
    The comparison uses "<=" ("left").
    Also returns an array with the count for every bin.

    */

        var dArr = new Uint8Array(numVals.length);
        var binCounts = new Uint32Array(breakVals.length-1);
        var breaks = breakVals.slice(2);

        for (var i=0; i<numVals.length; i++) {
            var val = numVals[i];
            var binIdx = 0;
            if (val!==nanValue)
                binIdx = smoolakBS_left(breaks, numVals[i]);
            dArr[i] = binIdx+1;
            binCounts[binIdx]++;
        }
        return {"dArr":dArr, "binCounts":binCounts};
    }

    function discretizeArray(arr, maxBinCount, bin0Val) {
        /* This is the default for most users: discretize numeric values to
         * deciles. return an obj with dArr and binInfo */
        /* bin0Val is the value that is treated differently, it is kept in its
         * own bin */
        /* is bin0Val is null, switch off special bin0Value handling
        /* Code ported from Python cbAdd:discretizeArray */
        /* supports NaN special values */
        var breaks = [];

	// remove the Nan values - XX REVISIT
	for (let i = 0; i < arr.length; i++) {
	    if (Number.isNaN(arr[i])) {
	       arr[i] = -Infinity;
	    }
	}

        // sort expression values into a new array
        var arrSorted = arr.slice(); // slice() = "make copy"
        arrSorted.sort();

        var minPos = 0;
        if (arrSorted[0] == bin0Val) { // do we have any values in bin0? -> skip them and keep their position
            for (var i = 0, I = arrSorted.length; i < I; i++) {
                if (arrSorted[i] > bin0Val) {
                    minPos = i;
                    break;
                }
            }
        }
        var minVal = arrSorted[minPos];
        // calculate optimal bin size in numbers of cells
        var desiredBinSize = Math.floor((arrSorted.length - minPos) / (maxBinCount - breaks.length));
        var currentCount = 0;
        var binMin = arrSorted[minPos];
        var binMax;
        var lastValue;
        for (var i = minPos, I = arrSorted.length; i < I; i++) {
            // determine if current value can be used as a break
            // i.e. it is different from the previous
            var isBreak = false;
            if (lastValue !== undefined && arrSorted[i] > lastValue) {
                isBreak = true;
            }
            currentCount += 1;
            if (currentCount >= desiredBinSize && isBreak) {
                breaks.push(lastValue);
                binMin = arrSorted[i];
                currentCount = 0;
                if (breaks.length + 1 == maxBinCount + 2) {
                    breaks.push(binMin);
                    break;
                }
                // recalculate optimal bin size
                desiredBinSize = Math.floor((arrSorted.length - i) / (maxBinCount - breaks.length));
            }
            lastValue = arrSorted[i];
        }
        breaks.push(arrSorted[I - 1]);

        var fb = findBins(arr, bin0Val, breaks);
        var dArr = fb.dArr;
        var binCounts = fb.binCounts;

        var binInfo = [];

        var bin0MinMax = "Unknown"; // meta data often has empty string = "Unknown"
        if (bin0Val === 0) {
            bin0MinMax = 0;
        }
        if (bin0Val === FLOATNAN) { // this can only happen for expression matrices with "NAN" values in them
            bin0MinMax = "NaN";
        }
        binInfo.push([bin0MinMax, bin0MinMax, binCounts[0]]);

        var idx = binCounts[0];
        for (let i=0; i < breaks.length; i++) {
            // use sorted array of expression values
            // to get the exact break values
            var binMin = arrSorted[idx];
            var binCount = binCounts[i+1];
            idx += binCount - 1;
            var binMax = arrSorted[idx];
            idx += 1;
            binInfo.push( [binMin, binMax, binCount] );
        }
        return {"dArr": dArr, "binInfo": binInfo};
    }

    function discretizeArray_binSize(arr, maxBinCount, bin0Val) {
        /* discretize an array such that each bin has the same size, not the same number of cells */
        let minMax = cbUtil.arrMinMax(arr);
        let min = minMax[0];
        let max = minMax[1];
        let binSize = (max-min)/(maxBinCount-1);

        var binCounts = [];
        for (let i=0; i < maxBinCount; i++) {
            binCounts.push(0);
        }

        var dArr = [];
        for (let i=0; i < arr.length; i++) {
            var binIdx = Math.round( (arr[i]-min) / binSize ) 
            dArr.push( binIdx );
            binCounts[binIdx]++;
        }

        let binInfo = [];
        for (let i=0; i < maxBinCount; i++)
            binInfo.push( [i*binSize, (i+1)*binSize, binCounts[i]] );

        let ret = {};
        ret.dArr = dArr;
        ret.binInfo = binInfo;
        return ret;
    }

    this.locusToOffset = function(name) {
        /* for both gene and ATAC mode: */
        /* return an array [start, end, name] given a locus description (=a string: gene ID/symbol or chr|start|end) */
        var off = null;
        var geneId = name;
        //if (name.includes("|")) { // atac mode: name is chrom|start|end
        if (self.peakOffsets !== null) { // atac mode: name is chrom|start|end
            let pos = name.split("|");
            off = self.findAtacOffsets(pos[0], parseInt(pos[1]), parseInt(pos[2]));
        }
        else {
            var geneIds = self.findGenesExact(name);
            if (geneIds.length!==0) {
                geneId = geneIds[0];
                off = self.geneOffsets[geneIds[0]];
                if (geneIds.length>1)
                    alert("More than one match for gene name "+name+", using only first match.");
            }
        }

        if (off===null || off===undefined) {
            alert("internal error: there is no gene with the name "+name+" in the expression matrix");
            return;
        }

        let start = off[0];
        let len = off[1];
        let end = start+len;
        return [start, end, geneId];
    }

    this.namesToChunks = function(lociNames) {
        /* given a list of loci names, return a sorted list of "chunks",
         * Each chunk is an array of adjacent ranges.
         * [ [[offset1, end1, name1], [offset2, end2, name2] ] , ... ] */

        // transform to a flat list of [start, end, name], sorted by start
        let ranges = [];
        for (let name of lociNames) {
            let startEndName = self.locusToOffset(name);
            ranges.push( startEndName );
        }
        ranges.sort(function(a, b) { return b[0] - a[0]; });
        return cbUtil.rangesToChunks(ranges);
    }

    function exprRecordToArr(buf, start, ArrType, sampleCount) {
        /* return the expression values of a matrix record (buf from start on) as an ArrType array.
         * Values use 4 bytes, but matrices of integers that were built with a Python without numpy
         * before 2026-12 use 8 bytes per value (array.array "L"), while dataset.json says Uint32.
         * Reading them as 4-byte values gave every odd cell 0 and the wrong cells the values.
         * The values are small, so keep the low 4 bytes of each 8-byte value. */
        var byteCount = buf.length - start;
        if (byteCount === 8*sampleCount && ArrType === Uint32Array) {
            var arr64 = new Uint32Array(buf.slice(start, start+8*sampleCount).buffer);
            var exprArr = new Uint32Array(sampleCount);
            for (var i = 0; i < sampleCount; i++)
                exprArr[i] = arr64[2*i]; // little-endian: the low word comes first
            return exprArr;
        }
        var arrData = buf.slice(start, start+(4*sampleCount));
        return new ArrType(arrData.buffer);
    }

    function gunzipAndConvert(comprData, ArrType, sampleCount) {
        /* gunzip and convert the array type, return object with arr and desc */
        var buf = pako.inflate(comprData);
        // see python code in cellbrowser.py, function 'exprRowEncode':
        //# The format of a record is:
        //# - 2 bytes: length of descStr, e.g. gene identifier or else
        //# - len(descStr) bytes: the descriptive string descStr
        //# - array of n*4 bytes, n = number of cells

        // read the gene description
        var descLen = cbUtil.baReadUint16(buf, 0);
        var arr = buf.slice(2, 2+descLen);
        var geneDesc = String.fromCharCode.apply(null, arr);

        var exprArr = exprRecordToArr(buf, 2+descLen, ArrType, sampleCount);
        return {"arr":exprArr, "desc":geneDesc};
    }

    function sumAllArrs(ArrType, arrs) {
        /* given an array of arrays, return a new array of ArrType with the sum of these */
        let arrCount = arrs.length;
        let arrSize = arrs[0].length;
        let newArr = new ArrType(arrSize);
        for (let i=0; i<arrSize; i++) {
            let sum = 0.0;
            for (let j=0; j<arrCount; j++)
                sum += arrs[j][i];
            newArr[i] = sum;
        }
        return newArr;
    }

    function zAddArr(acc, a) {
        /* gene set score: add the z-scores of one gene's values (scaled to mean 0 and standard deviation 1 over
         * all cells) to acc = {sum: Float64Array, used: count}. A gene with the same value in all cells is left
         * out. Done per gene as it arrives, so a large set does not keep all its genes in memory. */
        let n = a.length;
        if (acc.sum===null)
            acc.sum = new Float64Array(n);
        let sum = 0.0, sumSq = 0.0;
        for (let i=0; i<n; i++) {
            sum += a[i];
            sumSq += a[i]*a[i];
        }
        let mean = sum/n;
        let sd = Math.sqrt(Math.max(0, sumSq/n - mean*mean));
        if (!(sd > 0))
            return;
        for (let i=0; i<n; i++)
            acc.sum[i] += (a[i]-mean)/sd;
        acc.used++;
    }

    this.loadExprAndDiscretize = function(locusName, onDone, onProgress, strategy, onError, combine) {
    /* optional: onError(message) is called if the data could not be loaded. */
    /* optional: combine is how several genes are made into one value per cell: "sum" (the default) or
     * "zmean", the mean of the z-scores of the genes, for gene set scores. With "zmean", onDone gets a sixth
     * argument, the number of genes used. */
    /* given a locus name, retrieve data from expression matrix
     * and call onDone with (array, discretizedArray, locusName, geneDesc (or ""),
     * binInfo).
     * locus name can be one of these:
     * - geneSym
     * - geneId=geneSym
     * - chr1|1000|2000 chrom range
     * - sums of either of these, e.g. PITX1+OTX2 or chr1|1000|2000+chr2|1000|2000
     * - a single gene or locus name, prefixed by "+", to add to the current array
     * - a single gene or locus name, prefixed by "-", to substract from the current array

     * "strategy" can be "cells" or "range" or "none". If "cells", bins will have an ideally equal number of cells.
     * if "range", bins will have an equal range between min-max (and somtimes no cells at all). If undefined,
     * is "cells". "none" switches off discretization.
     * */

        function allRangesDone() {
            /* sum/substract all arrays and call the callback */
            // create a summarized gene desc
            let geneDescs = [];
            let arrs = [];
            for (let r of loadedRanges) {
                arrs.push(r.arr);
                if (r.desc!=="") {
                    let desc = r.name;
                    if (r.desc===r.name) {
                        // try to get the symbol for a geneId - this should not be needed anymore
                        desc = self.getGeneInfo(desc).sym;
                    } else {
                        desc = r.desc;
                    }
                    geneDescs.push(desc);
                }
            }

            // set gene description to an ;-separated list for multi-gene mode and
            // to chrom:minStart-maxStart for ATAC mode
            let geneDesc;
            if (self.isAtacMode()) {
                let chrom = loadedRanges[0].name.split("|")[0];
                let minStart = loadedRanges[0].name.split("|")[1];
                let maxEnd = loadedRanges[loadedRanges.length-1].name.split("|")[2];
                geneDesc = chrom+":"+minStart+"-"+maxEnd;
            }
            else
                geneDesc = geneDescs.join("; ");

            // specVal is the value for the first bin, usually 0. But can also be -Infinity
            var specVal = 0;
            var matrixMin = self.getMatrixMin();
            if (matrixMin < 0)
                specVal = null; // null = no special bin handling at all
            if (matrixMin === FLOATNAN)
                specVal = FLOATNAN;

            let newArr = [];
            let usedCount = arrs.length;
            if (combine==="zmean") {
                // the mean of the z-scores, summed in onChunkDone
                newArr = new Float32Array(sampleCount);
                if (zAcc.used!==0)
                    for (let i=0; i<sampleCount; i++)
                        newArr[i] = zAcc.sum[i]/zAcc.used;
                usedCount = zAcc.used;
                specVal = null; // z-scores are negative and positive, there is no "not expressed" bin
            } else if (updateOp) {
                if (!self.currExprArr)
                    newArr = arrs[0]; // first click ever = there is nothing to add to. XX reset ... when?
                else
                    if (updateOp==="+")
                        newArr = cbUtil.arrAddMult(self.currExprArr, arrs);
                    else
                        newArr = cbUtil.arrSubMult(self.currExprArr, arrs);
            } else {
                if (arrs.length===1)
                    newArr = arrs[0];
                else
                    newArr = sumAllArrs(ArrType, arrs);
            }

            var discFunc = null;
            if (strategy==="range")
                discFunc = discretizeArray_binSize;
            else if (strategy="cells")
                discFunc = discretizeArray;
            else
                discFunc = null;

            
            var da = {};
            if (discFunc == null) {
                da.dArr = null;
                da.binInfo = null;
            } else {
                da = discFunc(newArr, self.exprBinCount, specVal);
            }

            self.currExprArr = newArr; // save it away, we'll need it for the next +<locus> operation

            onDone(newArr, da.dArr, locusName, geneDesc, da.binInfo, usedCount);
        }

        // this function gets called when a chunk has been loaded
        function onChunkDone(arr, ranges) {
            /* slice the buffer by ranges, convert each range and add to loadedRanges */
            for (let range of ranges) {
                let start = range[0];
                let end = range[1];
                let name = range[2];
                let comprData = arr.slice(start, end);
                if(DEBUG) console.log("Got expression data, size = "+comprData.length+" bytes");
                let exprInfo = gunzipAndConvert(comprData, ArrType, sampleCount);
                exprInfo.name = name;
                if (combine==="zmean") {
                    zAddArr(zAcc, exprInfo.arr);
                    exprInfo.arr = null;
                }

                loadedRanges.push(exprInfo);

                if (loadedRanges.length===namesToLoad.length) {
                    allRangesDone();
                }
            }
        }

        // start of function
        var ArrType = cbUtil.makeType(self.conf.matrixArrType); // need this later
        var sampleCount = self.conf.sampleCount;

        var loadedRanges = []; // arr of objects with .name, .desc and .arr
        var zAcc = {"sum": null, "used": 0}; // combine==="zmean": the sum of the z-scores so far

        let namesToLoad = [];
        let updateOp = null;

        if (locusName.startsWith("+") || locusName.startsWith("-")) {
            updateOp = locusName.substring(0, 1);
            namesToLoad = locusName.substring(1).split(updateOp); // strip the first character
        } else {
            if (locusName.endsWith("+")) // dev-metabolism+heatmaps+organoid has metabol names that end with +
                namesToLoad = [locusName];
            else
                namesToLoad = locusName.split("+");
        }

        let url = cbUtil.joinPaths([self.url, "exprMatrix.bin"]);
        let chunks = self.namesToChunks(namesToLoad);
        for (let ranges of chunks) {
            // submit http request from start of first range to end of last range
            let minStart = ranges[0][0];
            let maxEnd = ranges[ranges.length-1][1];
            let names = [];
            let relRanges = []
            for (let r of ranges) {
                names.push(r[2]);
                relRanges.push( [ r[0]-minStart, r[1]-minStart, r[2] ] );
            }

            cbUtil.loadFile(url+"?"+names.join("-"), Uint8Array, onChunkDone, onProgress, relRanges,
                minStart, maxEnd, onError);
        }
    };

    this.loadExprVec = function(geneSym, onDone, onProgress, otherInfo) {
    /* given a geneSym (string), retrieve array of values and call onDone with
     * (array, geneSym, geneDesc) */
        function onGeneDone(comprData, geneSym) {
            // decompress data and run onDone when ready
            self.exprCache[geneSym] = comprData;

            if(DEBUG) console.log("Got expression data, size = "+comprData.length+" bytes");
            var buf = pako.inflate(comprData);

            // see python code in cbAdd, function 'exprRowEncode':
            //# The format of a record is:
            //# - 2 bytes: length of descStr, e.g. gene identifier or else
            //# - len(descStr) bytes: the descriptive string descStr
            //# - array of n*4 bytes, n = number of cells

            // read the gene description
            var descLen = cbUtil.baReadUint16(buf, 0);
            var arr = buf.slice(2, 2+descLen);
            var geneDesc = String.fromCharCode.apply(null, arr);

            // read the expression array
            var sampleCount = self.conf.sampleCount;
            var matrixType = self.conf.matrixArrType;
            if (matrixType===undefined)
                alert("dataset JSON config file: missing matrixArrType attribute");
            var ArrType = cbUtil.makeType(matrixType);
            // 4 bytes per value, except some old integer matrices, see exprRecordToArr()
            var exprArr = exprRecordToArr(buf, 2+descLen, ArrType, sampleCount);

            onDone(exprArr, geneSym, geneDesc, otherInfo);
        }

        var start = 0;
        var lineLen = 0;

        if (self.isAtacMode()) {
            let r = cbUtil.parseRange(geneSym);
            if (r===null) {
                alert("Cannot color on "+geneSym+". This is an ATAC dataset, but the input does not look like a chromosome region in a format like chr1:1-1000.")
                    return;
            }
            let ranges = self.findOffsetsWithinPos(r.chrom, r.start, r.end);
            if (ranges.length === 0) {
                alert("cbData.js: "+geneSym+" does not match a single ATAC region.");
                onDone(null);
            }
            else if (ranges.length > 1) {
                alert("cbData.js: "+geneSym+" matches more than one ATAC region. Using only first one.");
            }

            let firstRange = ranges[0];
            start = firstRange[2];
            lineLen = firstRange[3];

        } else {

            let offsData = null;
            offsData = self.geneOffsets[geneSym];
            if (offsData===undefined) {
                alert("cbData.js: "+geneSym+" is not in the expression matrix");
                onDone(null);
            }
            start = offsData[0];
            lineLen = offsData[1];
        }

        var end = start + lineLen - 1; // end pos is inclusive

        var url = cbUtil.joinPaths([self.url, "exprMatrix.bin"]);

        if (geneSym in this.exprCache)
            onGeneDone(this.exprCache[geneSym], geneSym);
        else
            cbUtil.loadFile(url+"?"+geneSym, Uint8Array, onGeneDone, onProgress, geneSym,
                start, end);
    };

    this.loadClusterMarkers = function(markerIndex, clusterName, onDone, onProgress) {
    /* given the name of a cluster, return an array of rows with the cluster-specific genes */
        var url = cbUtil.joinPaths([self.url, "markers", "markers_"+markerIndex, clusterName.replace("/", "_")+".tsv"]);
        cbUtil.loadTsvFile(url, onMarkersDone, {"clusterName":clusterName});

        function onMarkersDone(papaResults, url, otherData) {
            var rows = papaResults.data;
            onDone(rows, otherData);
        }
    };

    this.getMetaFields = function() {
    /* return an array of the meta fields, in the format of the config file:
     * objects with 'name', 'label', 'valCounts', etc */
        return self.conf.metaFields;
    };

    this.addCustomMetaField = function(metaInfo) {
        //if (!self.customMeta)
            //self.customMeta = [];
        //self.customMeta.push(metaInfo);
        metaInfo.isCustom = true;
        self.conf.metaFields.unshift(metaInfo);
    }

    this.getConf = function() {
    /* return an object with a few general settings for the viewer:
     * - alpha: default transparency
     * - radius: circle default radius  */
        return self.conf;
    };

    this.isAtacMode = function() {
        return (self.conf.atacSearch!==undefined)
    }
    this.getMatrixIndex = function() {
    /* return an object with the geneSymbols or peak locations */
        if (self.isAtacMode())
            return self.peakOffsets;
        else
            return self.geneOffsets;
    };

    this.getRandomLocus = function() {
        if (self.isAtacMode())
            alert("getRandomLocus() not implemented for ATAC mode yet.")
        else {
            return cbUtil.keys(self.geneOffsets)[0];
            }
    }

    this.getGeneInfo = function(geneId) {
        /* given geneId, return an object with .geneId and .sym */
        var genes = self.geneOffsets;
        var sym = genes[geneId][2];
        return {"id":geneId, "sym":sym}; 
    }

    this.getGeneInfoAtac = function(geneId) {
        /* in atac mode: given geneId, return an object with .sym, .chrom, .chromStart (the TSS) and
         * .geneStart/.geneEnd (the whole gene) */
        var geneTss = self.geneToTss[geneId];
        // geneLoc is [chrom, tss, geneIds], see indexGenesAtac()
        var geneChrom = geneTss[0];
        var tssStart = geneTss[1];
        var geneIdx = geneTss[2];
        // geneLocs is [start, end, strand, geneIdAndSymbol], see indexGenesAtac()
        var geneLoc = self.geneLocs[geneChrom][geneIdx];
        var sym = geneLoc[3];
        // backwards compatibility: gene names can include symbols
        if (sym.indexOf("|")!==-1)
            sym = sym.split("|")[1];
        return {"chrom" : geneChrom, "chromStart":tssStart, "sym":sym, "geneStart":geneLoc[0], "geneEnd":geneLoc[1]};
    }

    this.getCellIdMeta = function() {
    /* return the cell ID meta field */
        for (let metaInfo of self.conf.metaFields)
            if (!metaInfo.isCustom)
                return metaInfo;
    }


    this.loadCellIds = function(idxArray, onDone, onProgress) {
        /* Get the cellId strings, the first meta field, for the integer IDs of cells in idxArray.
         * Calls onDone with an array of strings.
         * If idxArray is null, gets all cellIds */

        function mapIdxToId(idxArray) {
            /* Internally cells are referred to by an array of cell indices.
               Translate an array of these numbers to an array of strings */

            if (idxArray===null)
                return self.cellIds;

            var idList = [];
            for (var i=0; i<idxArray.length; i++) {
                var cellIdx = idxArray[i];
                idList.push(self.cellIds[cellIdx]);
            }
            return idList;
        }

        function onIdsDone (text) {
            /* called when the cellIds are loaded. comprText is the whole gzip'ed text file, one ID per line. */
            self.cellIds = text.split("\n");
            onDone(mapIdxToId(idxArray));
        }

        // start of loadCellIds
        if (self.cellIds===undefined) {
            // if we haven't loaded them yet, trigger the cellId load
            let cellIdMeta = self.getCellIdMeta();
            self._startMetaLoad(cellIdMeta, "comprText", onIdsDone, onProgress, idxArray)
        }
        else
            onDone(mapIdxToId(idxArray));
    }

    this.loadFindCellIds = function(findIds, onSearchDone, onProgress, hasWildcards) {
        /* load the all cell IDs then convert a given array of IDs to the matching cell indexes.
         * Returns a pair of (matching cell indices, array of not found identifiers) */
        function mapIdsToIdx(findIds) {
            var cellIds = self.cellIds;

            var notFoundIds = [];
            var idArr = [];

            if (hasWildcards) {
                var foundIds = {}; // = set = removes any duplicates
                for (var i=0; i<findIds.length; i++) {
                    var searchId = findIds[i];
                    var searchRe = new RegExp(searchId);
                    var foundOne = false;
                    for (var cellIdx = 0; cellIdx<cellIds.length; cellIdx++) {
                        var cellId = cellIds[cellIdx];
                        if (searchRe.exec(cellId)!==null) {
                            foundIds[cellIdx] = null;
                            foundOne = true;
                        }
                    }
                    if (!foundOne)
                        notFoundIds.push(searchId);
                }
                idArr = cbUtil.keys(foundIds); // convert to array
                idArr.sort();
            }
            else {
                for (let i=0; i<findIds.length; i++) {
                    let searchId = findIds[i];
                    var foundIdx = cellIds.indexOf(searchId);
                    if (foundIdx===-1)
                        notFoundIds.push(searchId);
                    else
                        idArr.push(foundIdx);

                }
            }
            return [idArr, notFoundIds];
        }

        function onIdsDone (text) {
            /* called when the cellIds are loaded. comprText is the whole gzip'ed text file, one ID per line. */
            self.cellIds = text.split("\n");
            onSearchDone(mapIdsToIdx(findIds));
        }

        if (self.cellIds===undefined)
            // trigger the cellId load
            self._startMetaLoad(self.getMetaFields()[0], "comprText", onIdsDone, onProgress)
        else
            onSearchDone(mapIdsToIdx(findIds));
    }

    this.loadMetaForCell = function(cellIdx, onDone, onProgress) {
    /* for a given cell, call onDone with an array of the metadata values, as strings. */
        // first we need to lookup the offset of the line and its length from the index
        var url = cbUtil.joinPaths([self.url, "meta.index"]);
        var start = (cellIdx*6); // four bytes for the offset + 2 bytes for the line length
        if (self.conf.metaNeedsEightBytes)
            start = (cellIdx*10); // meta files > 4GB need 8 bytes for the offset + 2 for the line length
        var end   = start+6;

        function lineDone(text) {
            /* called when the line from meta.tsv has been read */
            var fields = text.split("\t");
            fields[fields.length-1] = fields[fields.length-1].trim(); // remove newline
            onDone(fields);
        }

        function offsetDone(arr) {
            /* called when the offset in meta.index has been read */
            var offset;
            if (self.conf.metaNeedsEightBytes)
                offset = cbUtil.baReadBigOffset(arr, 0);
            else
                offset = cbUtil.baReadOffset(arr, 0);

            var lineLen = cbUtil.baReadUint16(arr, 4);
            // now get the line from the .tsv file
            var url = cbUtil.joinPaths([self.url, "meta.tsv"]);
            cbUtil.loadFile(url+"?"+cellIdx, "string", lineDone, onProgress, null,
                offset, offset+lineLen);
        }

        // chrome caching sometimes fails with byte range requests, so add cellidx to the URL
        cbUtil.loadFile(url+"?"+cellIdx, Uint8Array, function(byteArr) { offsetDone(byteArr); },
            undefined, null, start, end);
    };

    function countAndSort(arr) {
        /* count values in array, return an array of [value, count]. */
        //var counts = {};
        var counts = new Map(); // this is a relatively recent Javascript feature, but is faster
        for (var i=0; i < arr.length; i++) {
            var num = arr[i];
            //without the Map(), it's a bit slower: counts[num] = counts[num] ? counts[num] + 1 : 1;
            counts.set(num, (counts.get(num) | 0) + 1);
        }
        var entries = Array.from(counts.entries());
        entries.sort(function(a,b) { return a[0]-b[0]});
        return entries;
    }

    // Todo: check one day if this really faster than a simple iteration
    function smoolakBS_left(arr, find) {
	// binary search, returns index left of insert point
	// based on https://jsperf.com/binary-search-in-javascript/7
        // insert_left based on https://rosettacode.org/wiki/Binary_search
	var lo = 0;
	var hi = arr.length - 1;
	var i;
	while(lo <= hi) {
	    i = ((lo + hi) >> 1);
	    if(arr[i] >= find)
		hi = i - 1;
            else
	    //if (arr[i] < find)
		lo = i + 1;
	    //else
		//{ return lo; }
	}
	return lo;
    }

    function addToGeneSynsAndSplit(geneSyns, name) {
        /* given a symbol which can be geneId|sym, append to geneSyn array 1 or 2 tuples with [searchKey, geneId] */
        var geneId = name;
        var sym = name;
        if (name.indexOf("|")===-1) {
            // datasets with only one gene name: old behavior
            geneSyns.push( [name.toLowerCase(), name] );
        } else {
            // dataset with geneId and symbol
            var parts = name.split("|");
            geneId = parts[0];
            sym = parts[1];
            geneSyns.push( [geneId.toLowerCase(), geneId] );
            geneSyns.push( [sym.toLowerCase(), geneId] );
        }
        return [geneId, sym];
    }

    this.indexGenes = function() {
    /* for the case of normal gene mode, not ATAC-mode: split geneId from symbol to allow fast lookups of the symbols 
     * changes self.geneOffsets from geneId|symbol -> [start, end] to geneId -> [start, end, symbol] 
     * (allows us to use the geneId everywhere instead of a new geneNumber)
     * Creates self.geneSyns as array of [synonym, geneId]  - for searching, allows 1:many relationships */
        var newIdx = {};
        var geneIdx = self.geneOffsets;
        var geneSyns = [];
        let geneCount = 0;
        for (var geneName in geneIdx) { // as of 2019, faster than Object.entries()
            // a geneName can be either a single symbol or a string like geneId|sym
            var offsets = geneIdx[geneName];
            var geneIdSym = addToGeneSynsAndSplit(geneSyns, geneName);
            var geneId = geneIdSym[0];
            var sym = geneIdSym[1];
            newIdx[geneId] = [offsets[0], offsets[1], sym];
            geneCount++;
        }
        self.geneOffsets = newIdx;
        self.geneSyns = geneSyns;
        self.geneCount = geneCount;
    }

    function searchGeneNames(geneSyns, searchStr) {
        /* search the geneSyns (arr of [syn, geneId]) for matches. Return arr of geneId */
        var foundIds = [];
        for (var i=0; i<geneSyns.length; i++) {
            var synRow = geneSyns[i];
            var syn = synRow[0];
            if (syn.startsWith(searchStr) || syn.endsWith(searchStr))
                foundIds.push(synRow[1]);
        }
        return foundIds;
    }

    this.findGeneIdsPrefixSuffix = function(searchStr) {
        /* return an array of matching geneIds for searchStr, uses self.geneSyns */
        searchStr = searchStr.toLowerCase();
        var geneSyns = self.geneSyns;

        var foundIds = searchGeneNames(geneSyns, searchStr);
        return foundIds;
    }

    this.findGenes = function(searchStr) {
    /* searches self.geneSyns. 
     * for which the name start with searchStr (case-ins.) or end with searchStr .
     * returns an array of objects with .id and .sym.
     * There is a version using this for ATAC mode, see findGenesAtac()
     * */
        var foundIds = self.findGeneIdsPrefixSuffix(searchStr);
        var geneNameObjs = [];
        for (var geneId of foundIds)
            geneNameObjs.push(self.getGeneInfo(geneId)); // for selectizeSendGenes

        return geneNameObjs;
    };

    this.allGeneIds = function() {
    /* return all gene IDs as an array */
        //return Object.keys(self.geneOffsets);
        let ids = [];
        for (let g in self.geneOffsets)
            if (g!=="_range")
                ids.push(g);
        return ids;
    }

    this.findGenesExact = function(geneSym) {
        /* search the geneSyns (arr of [syn, geneId]) for matches. Return arr of geneIds 
         * Used to resolve symbol to geneId (symToGene). Ignores case.*/
        geneSym = geneSym.toLowerCase();
        var geneSyns = self.geneSyns;
        var foundIds = [];
        for (var i=0; i<geneSyns.length; i++) {
            var synRow = geneSyns[i];
            var syn = synRow[0];
            if (syn===geneSym)
                foundIds.push(synRow[1]);
        }
        return foundIds;
    }

    this.mustFindOneGeneExact= function(symOrId) { 
        /* given a geneId or symbol, return the geneId. If 0 or >1 are found, abort and show error message. */
        if (symOrId.indexOf("|")!==-1)
            symOrId = symOrId.split("|")[0];

        let geneIds = self.findGenesExact(symOrId);
        if (geneIds.length===0) {
            alert("Could not find gene symbold or ID: "+symOrId);
            return null;
        }
        if (geneIds.length>1) {
            alert("Found more than one geneId for symbol, using only the first match: "+symOrId);
        }
        return geneIds[0];
    }

    this.isGeneId = function (geneId) {
        /* check if a given string is a geneId */
        return (geneId in self.geneOffsets);
    }

    function pickTssForGene(loc) {
        /* given a chromLoc tuple (start, end, strand, sym), return the TSS of the gene (start or end )*/
        var start = loc[0];
        var end = loc[1];
        var strand = loc[2];
        var sym = loc[3];
        var tss = start;
        if (strand==="-")
            tss = end;
        return tss;
    }

    this.indexGenesAtac = function () {
        /* like indexGenes(), but for ATAC mode.
         * db.geneLocs has the genes as chrom -> list of [start, end, strand, geneId|sym ( as string ) ] 
         * where geneName can be geneId|sym or just sym.
         * create self.geneToTss geneId -> [chrom, tssStart, geneIdx] for TSS lookups
         * and self.geneSyns = [ [geneSyn, geneId], ... ] for quick search (syn is a symbol or id)
         * */
        var geneToTss = {}
        var geneLocs = self.geneLocs;
        var geneSyns = [];
        //for (chrom, chromLocs] of Object.entries(self.geneLocs))  // old-school for... in is faster than .entries !
        for (var chrom in geneLocs) {
            var chromLocs = self.geneLocs[chrom];
            for (var geneIdx = 0; geneIdx < chromLocs.length; geneIdx++) {
                var geneLoc = chromLocs[geneIdx];
                var tss = pickTssForGene(geneLoc);

                var sym = geneLoc[3];
                var geneId = sym;
                if (sym.indexOf("|")!==-1) {
                    var parts = sym.split("|");
                    geneId = parts[0];
                    sym = parts[1];
                }

                if (sym in geneToTss) {
                    sym = sym+"_"+chrom; // same symbol, but on two different chromosomes
                    if(DEBUG) console.log(sym+" appears twice on the some chromosome. Quick search broken?");
                }
                    

                geneToTss[geneId] = [chrom, tss, geneIdx];

                geneSyns.push( [sym.toLowerCase(), geneId] )
                geneSyns.push( [geneId.toLowerCase(), geneId] )
            }
        }
        self.geneToTss = geneToTss;
        self.geneSyns = geneSyns;
    }

    this.findGenesAtac = function(searchStr) {
        /* like findGenes(), but for ATAC mode: return an array of {.id and .sym} given a search string  */
        //var geneInfos = cbUtil.searchKeys(self.geneToTss, searchStr);
        var geneIds = self.findGeneIdsPrefixSuffix(searchStr);

        if (geneIds.length===0)
            return [];

        var geneNameObjs = [];
        for (var geneId of geneIds) {
            var gene = self.getGeneInfoAtac(geneId);
            geneNameObjs.push({id:geneId, sym:gene.sym}); // same format as findGenes()
        }
        return geneNameObjs;
    }

    this.findAtacOffsets = function(chrom, start, end) {
        /* return a single arr with [offset, end] into the matrix file that matches chrom, start, end */
        var chromRanges = self.peakOffsets[chrom];
        if (chromRanges===undefined) {
            alert("This gene is on "+chrom+" but there are no peaks at all on this chromosome.")
            return;
        }
        for (let rangeArr of chromRanges) {
            let rangeStart = rangeArr[0];
            let rangeEnd = rangeArr[1];
            if (start === rangeStart && rangeEnd === end) {
                return [rangeArr[2], rangeArr[3]];
            }
        }
        return null;
    }

    this.findOffsetsWithinPos = function(chrom, start, end) {
        /* return an array of arrays [start,end,offset,length] about all included atac regions
         * that are within chrom:start-end*/
        var chromRanges = self.peakOffsets[chrom];
        if (chromRanges===undefined) {
            alert("This gene is on "+chrom+" but there are no peaks at all on this chromosome.")
            return;
        }

        var foundArr = [];
        for (let rangeArr of chromRanges) {
            let rangeStart = rangeArr[0];
            let rangeEnd = rangeArr[1];
            if (start <= rangeStart && rangeEnd <= end) {
                foundArr.push( rangeArr );
            }
        }
        return foundArr;
    }

    this.findRangesByGene = function(geneId) {
        /* return object with .ranges = all ranges flanking a gene, and .pos = object
         * with chrom/start/end of area around the gene */
        // get position of gene
        var tssInfo = self.geneToTss[geneId];
        var geneChrom = tssInfo[0];
        var tssStart = tssInfo[1];
        var geneIdx = tssInfo[2];

        var chromLocs = self.geneLocs[geneChrom];

        // determine TSS of left and right neighbor gene
        var leftTss = 0;
        if (geneIdx > 0)
            leftTss = pickTssForGene(chromLocs[geneIdx-1]);

        // determine TSS of right neighbor gene
        var rightTss = 1e10; // = I do not have chrom size date in .js
        if (geneIdx+1 < chromLocs.length)
            rightTss = pickTssForGene(chromLocs[geneIdx+1]);

        var res = {}
        res.ranges = self.findOffsetsWithinPos(geneChrom, leftTss, rightTss);
        res.pos = { chrom:geneChrom, start:leftTss, end:rightTss };
        return res;
    }

    this.getName = function() {
    /* return name of current dataset*/
        if (self.conf!==null)
            return self.conf.name;
        else
            return self.name;
    };

    this.preloadAllMeta = function() {
        /* start loading all meta value vectors and add them to db.allMeta. */
        self.allMeta = {};

        function doneMetaVec(arr, metaInfo, otherInfo) {
            self.allMeta[metaInfo.name] = arr;
            delete self.metaCache[fieldIdx];
        }

        var metaFieldInfo = self.getMetaFields();
        for (var fieldIdx = 0; fieldIdx < metaFieldInfo.length; fieldIdx++) {
           var fieldInfo = metaFieldInfo[fieldIdx];
           if (fieldInfo.type==="uniqueString" || fieldInfo.arr)
               continue;
           self.loadMetaVec(fieldInfo, doneMetaVec);
        }
    }

    this.getMatrixMin = function() {
        /* return the minimum value in the matrix */
       var validNames = self.getMatrixIndex();
       var matrixMin = 0;
       if ("_range" in validNames)
           matrixMin = validNames["_range"][0];
       if (matrixMin === null)
           matrixMin = FLOATNAN;
        return matrixMin;
    }

    this.preloadGenes = function(geneSyms, onDone, onProgress, strategy) {
       /* start loading the gene expression vectors in the background. call onDone when done. */
       var validGenes = self.geneOffsets;

       var loadCounter = 0;
       if (geneSyms) {
           for (var i=0; i<geneSyms.length; i++) {
               var geneId = geneSyms[i][0];
               //if (! (sym in validGenes)) {
                  //alert("Error: "+sym+" is in quick genes list but is not a valid gene");
                  //continue;
               //}
               if (geneId.indexOf("|")!==-1 && !self.conf.atacSearch)
                   geneId = geneId.split("|")[0];

                self.loadExprAndDiscretize(
                   geneId,
                   function(exprVec, discExprVec, geneSym, geneDesc, binInfo) {
                       self.quickExpr[geneSym] = [discExprVec, geneDesc, binInfo, exprVec];
                       loadCounter++;
                       if (loadCounter===geneSyms.length) onDone();
                   },
                   onProgress, strategy);
           }
        }
    };

    this.loadGeneSetExpr = function(onDone) {
        /* return array of [geneSym, discExprVec, geneDesc, binInfo] */
        // XX this should return an object -> more readable
        var setInfo = [];

        for (var geneInfo of self.conf.quickGenes) {
            var geneSym = geneInfo[0];
            var exprInfo = self.quickExpr[geneSym]; // contains: [discExprVec, geneDesc, binInfo, rawExprVec]
            var newInfo = [geneSym, exprInfo[0], exprInfo[1], exprInfo[2], exprInfo[3]];
            setInfo.push(newInfo);
        }
        onDone(setInfo);
    };

    this.removeAllCustomAnnots = function() {
        /* remove all custom annotation fields */
        var newMetaInfo = [];
        for (let metaField of self.conf.metaFields) {
            if (!metaField.isCustom)
                newMetaInfo.push(metaField);
        }
        self.conf.metaFields = newMetaInfo;
    }

    this.loadGeneLocs = function(dbAndGene, fileInfo, onLoadDone) {
        /* load genes/dbAndGene.json into db.geneLocs */

        function genesDone(data) {
            self.geneLocs = data;
            self.indexGenesAtac();
            onLoadDone();
        }

        var addUrl = "";
        if (fileInfo)
            addUrl = "#"+fileInfo.md5
        url = cbUtil.dataUrl(["genes", dbAndGene+".json"])+addUrl;
        cbUtil.loadJson(url, genesDone, true);
    }

}

// a few automated test, run via node
// This should be done with a framework, one day
if (typeof window === 'undefined') {
    var ranges = [
            [0, 5, "early start"],
            [1, 10, "hi"],
            [10, 20, "hi2"],
            [20, 30, "hi3"],
            [100, 200, "late  end"]
        ]
    
    const DEBUG = false;
    if(DEBUG) console.log( cbUtil.rangesToChunks( ranges ) );
}
