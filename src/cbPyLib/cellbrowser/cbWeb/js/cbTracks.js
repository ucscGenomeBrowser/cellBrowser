// A small genome track viewer for the Cell Browser's genome tracks panel: bigWig and bigBed files from track hubs,
// a gene track with a trix search index, tracks with features given in memory (the peaks of an ATAC dataset) and
// highlighted regions. It replaces igv.js for this panel, see Redmine #39007.
//
// Loading speed is the point of it: igv.js reads the start of a bigWig or bigBed file in a chain of small requests
// that wait for each other (header, zoom headers, chromosome list, index root, ...), which made the panel take
// 10 seconds or more far from California. Here, the header, zoom headers, field definitions and chromosome list of
// a file are read with one request, the index is read one level at a time with nearby nodes merged into one
// request, and the data blocks of a region are merged the same way. Headers and index nodes stay cached for the
// page, so panning and reopening the panel do not read them again.
//
// Formats: kent/src/inc/bbiFile.h, bwgInternal.h, bigBed.h, cirTree.h, bPlusTree.h, trix.h.

/* jshint esversion: 8 */
/* global pako */

var cbTracks = (function() {
    "use strict";

    var cBigWigMagic = 0x888FFC26;
    var cBigBedMagic = 0x8789F2EB;
    var cFirstRead = 65536;     // bytes read at the start of a file: header, zoom headers, autoSql, chromosome list
    var cMergeGap = 32768;      // index nodes or data blocks closer than this are read with one request
    var cBedMaxSpan = 5000000;  // a bigBed wider than this is drawn as a density from its zoom levels
    var cLabelW = 140;          // width of the track name column, in CSS pixels
    var cRulerH = 28;
    var cMinSpan = 40;          // the smallest view, in bp

    // ---- reading files ----

    function fetchRange(url, start, len) {
        /* resolve to an ArrayBuffer with bytes start..start+len-1 of url. A server that ignores the Range header
         * sends the whole file, then the part is cut out. A range that ends after the end of the file is OK. */
        var hdrs = {Range: "bytes="+start+"-"+(start+len-1)};
        return fetch(url, {headers: hdrs}).then(function(resp) {
            if (!resp.ok)
                throw new Error("HTTP error "+resp.status+" for "+url);
            return resp.arrayBuffer().then(function(buf) {
                return resp.status===206 ? buf : buf.slice(start, start+len);
            });
        });
    }

    function u64(dv, off) {
        /* a little-endian unsigned 64 bit number. Exact up to 2^53, plenty for file offsets. */
        return dv.getUint32(off, true) + dv.getUint32(off+4, true) * 4294967296;
    }

    function cString(bytes, start, maxLen) {
        /* a 0-terminated or 0-padded ASCII string */
        var end = start;
        var stop = maxLen===undefined ? bytes.length : Math.min(bytes.length, start+maxLen);
        while (end < stop && bytes[end]!==0)
            end++;
        return new TextDecoder().decode(bytes.subarray(start, end));
    }

    function inflate(bytes) {
        return pako.inflate(bytes);
    }

    function RemoteFile(url) {
        /* byte ranges of a file, cached. Used for the header and the index, not for the data. */
        this.url = url;
        this.chunks = [];   // {start, end, bytes}, sorted by nothing in particular, there are few
        this.pending = [];  // {start, end, promise}
    }

    RemoteFile.prototype.cached = function(start, len) {
        /* a Uint8Array of the bytes if they are in the cache, else null */
        for (var c of this.chunks)
            if (start >= c.start && start+len <= c.end)
                return c.bytes.subarray(start-c.start, start-c.start+len);
        return null;
    };

    RemoteFile.prototype.ensure = async function(ranges) {
        /* make sure all [start, len] ranges are cached: wait for reads that are under way, read the others,
         * neighbors merged into one request. A range that goes past the end of the file is cached up to the end. */
        var self = this;
        var waits = [];
        var need = [];
        for (var r of ranges) {
            var start = r[0], end = r[0]+r[1];
            if (self.covered(start, end))
                continue;
            var p = self.pending.find(function(pd) { return start >= pd.start && end <= pd.end; });
            if (p)
                waits.push(p.promise);
            else
                need.push([start, end]);
        }
        need.sort(function(a, b) { return a[0]-b[0]; });
        var merged = [];
        for (var n of need) {
            var last = merged[merged.length-1];
            if (last && n[0] <= last[1]+cMergeGap)
                last[1] = Math.max(last[1], n[1]);
            else
                merged.push([n[0], n[1]]);
        }
        for (var m of merged) {
            var mStart = m[0], mEnd = m[1];
            var pend = {start: mStart, end: mEnd};
            pend.promise = fetchRange(self.url, mStart, mEnd-mStart).then(function(buf) {
                var bytes = new Uint8Array(buf);
                // the range may have been cut at the end of the file
                self.chunks.push({start: this.start, end: this.start+bytes.length, bytes: bytes, want: this.end});
            }.bind(pend)).finally(function() {
                self.pending.splice(self.pending.indexOf(this), 1);
            }.bind(pend));
            self.pending.push(pend);
            waits.push(pend.promise);
        }
        await Promise.all(waits);
    };

    RemoteFile.prototype.covered = function(start, end) {
        /* is start..end in one chunk, counting a chunk that was cut at the end of the file as reaching to where
         * it was meant to end */
        for (var c of this.chunks)
            if (start >= c.start && end <= Math.max(c.end, c.want || 0))
                return true;
        return false;
    };

    RemoteFile.prototype.bytes = async function(start, len) {
        /* a Uint8Array with these bytes, possibly shorter at the end of the file */
        await this.ensure([[start, len]]);
        for (var c of this.chunks)
            if (start >= c.start && start < c.end && start+len <= Math.max(c.end, c.want || 0))
                return c.bytes.subarray(start-c.start, Math.min(c.end, start+len)-c.start);
        throw new Error("Could not read bytes "+start+"-"+(start+len)+" of "+this.url);
    };

    // ---- bigWig and bigBed ----

    var gFiles = {}; // url -> BbiFile, for the whole page

    function bbiFile(url) {
        if (!gFiles[url])
            gFiles[url] = new BbiFile(url);
        return gFiles[url];
    }

    function BbiFile(url) {
        this.url = url;
        this.file = new RemoteFile(url);
        this.hdrPromise = null;
    }

    BbiFile.prototype.header = function() {
        if (!this.hdrPromise)
            this.hdrPromise = this.readHeader();
        return this.hdrPromise;
    };

    BbiFile.prototype.readHeader = async function() {
        /* the header, zoom headers, autoSql, extra indexes and chromosome list. They are all before the data, so
         * one request usually gets them all. */
        var f = this.file;
        var bytes = await f.bytes(0, cFirstRead);
        var dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
        var magic = dv.getUint32(0, true);
        if (magic!==cBigWigMagic && magic!==cBigBedMagic) {
            if (dv.getUint32(0, false)===cBigWigMagic || dv.getUint32(0, false)===cBigBedMagic)
                throw new Error("big-endian files are not supported: "+this.url);
            throw new Error("not a bigWig or bigBed file: "+this.url);
        }
        var h = {
            isBigWig: magic===cBigWigMagic,
            version: dv.getUint16(4, true),
            zoomCount: dv.getUint16(6, true),
            chromTreeOffset: u64(dv, 8),
            dataOffset: u64(dv, 16),
            indexOffset: u64(dv, 24),
            fieldCount: dv.getUint16(32, true),
            definedFieldCount: dv.getUint16(34, true),
            autoSqlOffset: u64(dv, 36),
            totalSummaryOffset: u64(dv, 44),
            uncompressBufSize: dv.getUint32(52, true),
            extHeaderOffset: u64(dv, 56),
            zooms: [],
            fields: null,
            extraIndexes: [],
            chromIds: {},
            chromNames: [],
            chromSizes: {}
        };
        // everything up to the start of the data, if the first read was not enough
        var needEnd = Math.max(h.dataOffset, 64+h.zoomCount*24);
        if (needEnd > bytes.length) {
            bytes = await f.bytes(0, needEnd);
            dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
        }
        for (var i=0; i<h.zoomCount; i++) {
            var o = 64+i*24;
            h.zooms.push({reduction: dv.getUint32(o, true), dataOffset: u64(dv, o+8), indexOffset: u64(dv, o+16)});
        }
        if (h.autoSqlOffset)
            h.fields = parseAutoSql(cString(bytes, h.autoSqlOffset));
        if (h.extHeaderOffset && h.extHeaderOffset+12 <= bytes.length) {
            var count = dv.getUint16(h.extHeaderOffset+2, true);
            var listOff = u64(dv, h.extHeaderOffset+4);
            for (var j=0; j<count && listOff+j*20+20 <= bytes.length; j++) {
                var lo = listOff+j*20;
                h.extraIndexes.push({offset: u64(dv, lo+4), fieldId: dv.getUint16(lo+16, true)});
            }
        }
        readChromTree(bytes, dv, h.chromTreeOffset, h);
        return h;
    };

    function parseAutoSql(text) {
        /* the field names of an autoSql table definition */
        var names = [];
        var body = text.slice(text.indexOf("(")+1);
        for (var line of body.split("\n")) {
            var m = line.match(/^\s*[\w\[\]]+\s+(\w+)\s*;/);
            if (m)
                names.push(m[1]);
        }
        return names;
    }

    function readChromTree(bytes, dv, off, h) {
        /* the B+ tree with the chromosome names, all of it is in bytes */
        var keySize = dv.getUint32(off+8, true);
        function readNode(nodeOff) {
            var isLeaf = bytes[nodeOff];
            var count = dv.getUint16(nodeOff+2, true);
            var p = nodeOff+4;
            for (var i=0; i<count; i++) {
                if (isLeaf) {
                    var name = cString(bytes, p, keySize);
                    var id = dv.getUint32(p+keySize, true);
                    h.chromIds[name] = id;
                    h.chromNames[id] = name;
                    h.chromSizes[name] = dv.getUint32(p+keySize+4, true);
                    p += keySize+8;
                } else {
                    readNode(u64(dv, p+keySize));
                    p += keySize+8;
                }
            }
        }
        readNode(off+32);
    }

    BbiFile.prototype.chromId = function(h, chrom) {
        /* the file's id of a chromosome, also when one says chr1 and the other 1. undefined if it is not there. */
        if (chrom in h.chromIds)
            return h.chromIds[chrom];
        var alt = chrom.startsWith("chr") ? chrom.slice(3) : "chr"+chrom;
        if (alt in h.chromIds)
            return h.chromIds[alt];
        if (chrom==="chrM" && "MT" in h.chromIds)
            return h.chromIds.MT;
        return undefined;
    };

    BbiFile.prototype.rtreeBlocks = async function(indexOffset, chromId, start, end) {
        /* the data blocks {offset, size} of the R tree at indexOffset that overlap the region. The tree is read
         * one level at a time, all nodes of a level at once. */
        var f = this.file;
        // the header and the root node, and often the next level too, in one request
        await f.ensure([[indexOffset, cFirstRead]]);
        var hdr = await f.bytes(indexOffset, 48);
        var hdv = new DataView(hdr.buffer, hdr.byteOffset, hdr.byteLength);
        var blockSize = hdv.getUint32(4, true);
        var nodeMax = 4 + blockSize*32;
        var level = [indexOffset+48];
        var blocks = [];
        function overlaps(dv, p) {
            var sc = dv.getUint32(p, true), sb = dv.getUint32(p+4, true);
            var ec = dv.getUint32(p+8, true), eb = dv.getUint32(p+12, true);
            return (chromId < ec || (chromId===ec && start < eb)) && (chromId > sc || (chromId===sc && end > sb));
        }
        while (level.length!==0) {
            await f.ensure(level.map(function(o) { return [o, nodeMax]; }));
            var next = [];
            for (var nodeOff of level) {
                var nb = await f.bytes(nodeOff, nodeMax);
                var dv = new DataView(nb.buffer, nb.byteOffset, nb.byteLength);
                var isLeaf = nb[0];
                var count = dv.getUint16(2, true);
                for (var i=0; i<count; i++) {
                    if (isLeaf) {
                        var p = 4+i*32;
                        if (overlaps(dv, p))
                            blocks.push({offset: u64(dv, p+16), size: u64(dv, p+24)});
                    } else {
                        var q = 4+i*24;
                        if (overlaps(dv, q))
                            next.push(u64(dv, q+16));
                    }
                }
            }
            level = next;
        }
        return blocks;
    };

    async function readBlocks(url, blocks, uncompress) {
        /* the uncompressed data blocks, neighbors read with one request */
        blocks = blocks.slice().sort(function(a, b) { return a.offset-b.offset; });
        var groups = [];
        for (var b of blocks) {
            var g = groups[groups.length-1];
            if (g && b.offset <= g.end+cMergeGap) {
                g.blocks.push(b);
                g.end = Math.max(g.end, b.offset+b.size);
            } else
                groups.push({start: b.offset, end: b.offset+b.size, blocks: [b]});
        }
        var parts = await Promise.all(groups.map(function(g) {
            return fetchRange(url, g.start, g.end-g.start).then(function(buf) {
                var all = new Uint8Array(buf);
                return g.blocks.map(function(b) {
                    var raw = all.subarray(b.offset-g.start, b.offset-g.start+b.size);
                    return uncompress ? inflate(raw) : raw;
                });
            });
        }));
        return [].concat.apply([], parts);
    }

    BbiFile.prototype.zoomFor = function(h, bpPerPixel) {
        /* the index of the coarsest zoom level that still has at least one value per pixel, -1 for the data */
        var best = -1;
        for (var i=0; i<h.zooms.length; i++)
            if (h.zooms[i].reduction <= bpPerPixel && (best===-1 || h.zooms[i].reduction > h.zooms[best].reduction))
                best = i;
        return best;
    };

    BbiFile.prototype.readZoom = async function(h, zoomIdx, chrom, start, end) {
        /* zoom level records [{start, end, value (mean), max}] in the region */
        var chromId = this.chromId(h, chrom);
        if (chromId===undefined)
            return [];
        var blocks = await this.rtreeBlocks(h.zooms[zoomIdx].indexOffset, chromId, start, end);
        var datas = await readBlocks(this.url, blocks, h.uncompressBufSize > 0);
        var out = [];
        for (var d of datas) {
            var dv = new DataView(d.buffer, d.byteOffset, d.byteLength);
            for (var p=0; p+32 <= d.length; p+=32) {
                if (dv.getUint32(p, true)!==chromId)
                    continue;
                var s = dv.getUint32(p+4, true), e = dv.getUint32(p+8, true);
                if (e <= start || s >= end)
                    continue;
                var n = dv.getUint32(p+12, true);
                out.push({start: s, end: e, value: n ? dv.getFloat32(p+24, true)/n : 0, max: dv.getFloat32(p+20, true)});
            }
        }
        return out;
    };

    BbiFile.prototype.readWig = async function(h, chrom, start, end) {
        /* bigWig data [{start, end, value}] in the region */
        var chromId = this.chromId(h, chrom);
        if (chromId===undefined)
            return [];
        var blocks = await this.rtreeBlocks(h.indexOffset, chromId, start, end);
        var datas = await readBlocks(this.url, blocks, h.uncompressBufSize > 0);
        var out = [];
        for (var d of datas) {
            var dv = new DataView(d.buffer, d.byteOffset, d.byteLength);
            if (dv.getUint32(0, true)!==chromId)
                continue;
            var secStart = dv.getUint32(4, true);
            var step = dv.getUint32(12, true), span = dv.getUint32(16, true);
            var type = d[20], count = dv.getUint16(22, true);
            var p = 24;
            for (var i=0; i<count; i++) {
                var s, e, v;
                if (type===1) {        // bedGraph
                    s = dv.getUint32(p, true); e = dv.getUint32(p+4, true); v = dv.getFloat32(p+8, true); p += 12;
                } else if (type===2) { // variableStep
                    s = dv.getUint32(p, true); e = s+span; v = dv.getFloat32(p+4, true); p += 8;
                } else {               // fixedStep
                    s = secStart+i*step; e = s+span; v = dv.getFloat32(p, true); p += 4;
                }
                if (e > start && s < end)
                    out.push({start: s, end: e, value: v});
            }
        }
        return out;
    };

    function parseBedRecords(h, d, chromId, start, end, out) {
        /* append the bigBed records of one data block that overlap the region. chromId null: any chromosome. */
        var dv = new DataView(d.buffer, d.byteOffset, d.byteLength);
        var dec = new TextDecoder();
        var p = 0;
        while (p+12 <= d.length) {
            var cid = dv.getUint32(p, true), s = dv.getUint32(p+4, true), e = dv.getUint32(p+8, true);
            var q = p+12;
            while (q < d.length && d[q]!==0)
                q++;
            if ((chromId===null || cid===chromId) && e > start && s < end) {
                var rest = dec.decode(d.subarray(p+12, q));
                out.push(makeBedFeature(h, h.chromNames[cid], s, e, rest));
            }
            p = q+1;
        }
    }

    function makeBedFeature(h, chrom, start, end, rest) {
        /* {chrom, start, end, name, strand, thickStart, thickEnd, rgb, exons, fields} from a bigBed record.
         * Columns after definedFieldCount are extra fields (e.g. narrowPeak's signalValue), not bed columns. */
        var cols = rest==="" ? [] : rest.split("\t");
        var fields = [chrom, String(start), String(end)].concat(cols);
        var n = h.definedFieldCount || fields.length;
        var f = {chrom: chrom, start: start, end: end, fields: fields};
        f.name = n > 3 ? fields[3] : "";
        f.strand = n > 5 ? fields[5] : ".";
        if (n > 7) {
            f.thickStart = parseInt(fields[6]);
            f.thickEnd = parseInt(fields[7]);
        }
        if (n > 8 && fields[8] && fields[8]!=="0" && fields[8].indexOf(",")!==-1)
            f.rgb = "rgb("+fields[8]+")";
        if (n > 11) {
            var count = parseInt(fields[9]);
            var sizes = fields[10].split(","), starts = fields[11].split(",");
            f.exons = [];
            for (var i=0; i<count; i++)
                f.exons.push([start+parseInt(starts[i]), start+parseInt(starts[i])+parseInt(sizes[i])]);
        }
        return f;
    }

    BbiFile.prototype.readBed = async function(h, chrom, start, end) {
        /* bigBed features in the region */
        var chromId = this.chromId(h, chrom);
        if (chromId===undefined)
            return [];
        var blocks = await this.rtreeBlocks(h.indexOffset, chromId, start, end);
        var datas = await readBlocks(this.url, blocks, h.uncompressBufSize > 0);
        var out = [];
        for (var d of datas)
            parseBedRecords(h, d, chromId, start, end, out);
        return out;
    };

    BbiFile.prototype.findByName = async function(h, name) {
        /* the features whose indexed field (usually the name) is name, with the bigBed's extra index. [] if
         * there is no index or no such feature. */
        var idx = h.extraIndexes.find(function(x) { return x.fieldId===3; }) || h.extraIndexes[0];
        if (!idx)
            return [];
        var f = this.file;
        // the header and the root node, often also the next level, in one request
        await f.ensure([[idx.offset, cFirstRead]]);
        var hb = await f.bytes(idx.offset, 32);
        var hdv = new DataView(hb.buffer, hb.byteOffset, hb.byteLength);
        var blockSize = hdv.getUint32(4, true), keySize = hdv.getUint32(8, true), valSize = hdv.getUint32(12, true);
        if (new TextEncoder().encode(name).length > keySize)
            return [];
        var itemSize = keySize + Math.max(valSize, 8);
        var nodeOff = idx.offset+32;
        var found = null;
        for (var depth=0; depth<20 && found===null; depth++) {
            var nb = await f.bytes(nodeOff, 4+blockSize*itemSize);
            var dv = new DataView(nb.buffer, nb.byteOffset, nb.byteLength);
            var isLeaf = nb[0], count = dv.getUint16(2, true);
            if (isLeaf) {
                for (var i=0; i<count; i++) {
                    var p = 4+i*(keySize+valSize);
                    if (cString(nb, p, keySize)===name) {
                        found = {offset: u64(dv, p+keySize), size: u64(dv, p+keySize+8)};
                        break;
                    }
                }
                if (found===null)
                    return [];
            } else {
                // the last child whose first key is not after the name
                var child = u64(dv, 4+keySize);
                for (var j=1; j<count; j++) {
                    var pj = 4+j*(keySize+8);
                    if (cString(nb, pj, keySize) > name)
                        break;
                    child = u64(dv, pj+keySize);
                }
                nodeOff = child;
            }
        }
        if (found===null)
            return [];
        var datas = await readBlocks(this.url, [found], h.uncompressBufSize > 0);
        var all = [];
        parseBedRecords(h, datas[0], null, 0, Infinity, all);
        return all.filter(function(ft) { return ft.fields[idx.fieldId]===name; });
    };

    // ---- trix: the search index of the gene track ----

    var gTrix = {}; // ix url -> promise of [{prefix, offset}]

    function trixIndex(ixUrl) {
        if (!gTrix[ixUrl])
            gTrix[ixUrl] = fetch(ixUrl.replace(/\.ix$/, ".ixx")).then(function(resp) {
                if (!resp.ok)
                    throw new Error("HTTP error "+resp.status+" for the search index");
                return resp.text();
            }).then(function(text) {
                return text.split("\n").filter(function(l) { return l.length > 10; }).map(function(l) {
                    return {prefix: l.slice(0, l.length-10), offset: parseInt(l.slice(l.length-10), 16)};
                });
            });
        return gTrix[ixUrl];
    }

    async function trixSearch(ixUrl, word) {
        /* the ids for a word in a trix index (.ix and .ixx). The .ixx lists the first word prefix of each block of
         * the .ix, padded with spaces. */
        word = word.toLowerCase();
        var ixx = await trixIndex(ixUrl);
        if (ixx.length===0)
            return [];
        var size = ixx[0].prefix.length;
        var key = (word+"          ").slice(0, size);
        var first = 0;
        for (var i=0; i<ixx.length; i++)
            if (ixx[i].prefix < key)
                first = i;
        var last = ixx.length;
        for (var j=ixx.length-1; j>=0; j--)
            if (ixx[j].prefix > key)
                last = j;
        var start = ixx[first].offset;
        var buf = last < ixx.length ? await fetchRange(ixUrl, start, ixx[last].offset-start) :
            await fetch(ixUrl, {headers: {Range: "bytes="+start+"-"}}).then(function(r) {
                if (!r.ok)
                    throw new Error("HTTP error "+r.status+" for the search index");
                return r.arrayBuffer().then(function(b) { return r.status===206 ? b : b.slice(start); });
            });
        for (var line of new TextDecoder().decode(buf).split("\n")) {
            var sp = line.indexOf(" ");
            if (sp!==-1 && line.slice(0, sp)===word)
                return line.slice(sp+1).split(" ").map(function(x) { return x.replace(/,\d+$/, ""); });
        }
        return [];
    }

    // ---- the viewer ----

    function esc(s) {
        return String(s).replace(/[&<>"']/g, function(c) {
            return {"&":"&amp;", "<":"&lt;", ">":"&gt;", "\"":"&quot;", "'":"&#39;"}[c]; });
    }

    function prettyNum(n) {
        return Math.round(n).toLocaleString("en-US");
    }

    function scaleText(v) {
        /* the top of a signal track's scale, short: 0.465, 15, 347k, 1.2M */
        if (v >= 1e6)
            return +(v/1e6).toPrecision(2)+"M";
        if (v >= 1e4)
            return Math.round(v/1e3)+"k";
        return v >= 100 ? String(Math.round(v)) : String(+v.toPrecision(3));
    }

    function spanText(bp) {
        if (bp >= 1e6)
            return (bp/1e6).toFixed(bp >= 1e7 ? 0 : 1)+" Mb";
        if (bp >= 1e3)
            return (bp/1e3).toFixed(bp >= 1e4 ? 0 : 1)+" kb";
        return Math.round(bp)+" bp";
    }

    function View(div, opts) {
        /* opts: locus (string), tracks (list of track configs, see setTracks), chromSizesUrl, onClick(conf, hit, ev)
         * returns true when it handled the click, onLocusChange(locus), navEl (element for the locus box and zoom
         * buttons, else they go above the tracks) */
        var self = this;
        self.div = div;
        self.opts = opts;
        self.tracks = [];
        self.highlights = [];
        self.fixedScale = {}; // autoscale group -> the top of the scale the user set, else the view's maximum
        self.locus = {chr: "chr1", start: 0, end: 1000000};
        self.chromSizes = {};
        self.dragging = null;
        self.loadSeq = 0;
        self.destroyed = false;

        var el = document.createElement("div");
        el.className = "cbTrkView";
        el.cbView = self; // for debugging and tests
        el.style.cssText = "display:flex; flex-direction:column; height:100%; position:relative; font:11px sans-serif; color:#222";
        self.el = el;
        var nav = document.createElement("span");
        nav.className = "cbTrkNav";
        nav.style.cssText = "display:inline-flex; align-items:center; gap:4px";
        nav.innerHTML = "<input type=text class='cbTrkLocus' style='width:210px; font-size:12px; padding:1px 4px' "+
            "title='A gene, a chromosome, or a position like chr1:1,000-2,000. Press Enter to go there.'>"+
            "<button class='cbTrkOut ui-button ui-widget ui-corner-all' style='padding:0 7px' title='Zoom out'>&minus;</button>"+
            "<button class='cbTrkIn ui-button ui-widget ui-corner-all' style='padding:0 7px' title='Zoom in'>+</button>";
        if (opts.navEl)
            opts.navEl.appendChild(nav);
        else {
            nav.style.padding = "2px 4px";
            el.appendChild(nav);
        }
        self.nav = nav;
        self.ruler = document.createElement("canvas");
        self.ruler.style.cssText = "flex:none; display:block; cursor:text";
        self.ruler.title = "Drag to zoom into a region";
        el.appendChild(self.ruler);
        self.scroller = document.createElement("div");
        self.scroller.style.cssText = "flex:1; overflow-y:auto; overflow-x:hidden; position:relative";
        el.appendChild(self.scroller);
        self.canvas = document.createElement("canvas");
        self.canvas.style.cssText = "display:block; cursor:grab";
        self.scroller.appendChild(self.canvas);
        self.guide = document.createElement("div");
        self.guide.style.cssText = "position:absolute; top:0; bottom:0; width:1px; background:rgba(0,0,0,0.25); "+
            "pointer-events:none; display:none";
        el.appendChild(self.guide);
        self.popup = document.createElement("div");
        self.popup.style.cssText = "position:absolute; display:none; z-index:5; background:#fff; color:#222; "+
            "border:1px solid #999; box-shadow:2px 2px 6px rgba(0,0,0,0.3); padding:4px 8px; max-width:420px; "+
            "max-height:220px; overflow:auto; font:12px sans-serif; line-height:1.35";
        el.appendChild(self.popup);
        self.tip = document.createElement("div");
        self.tip.style.cssText = "position:absolute; display:none; z-index:6; background:#fff; color:#222; "+
            "border:1px solid #999; padding:2px 6px; font:12px sans-serif; white-space:nowrap; pointer-events:none";
        el.appendChild(self.tip);
        div.appendChild(el);

        self.locusInput = nav.querySelector(".cbTrkLocus");
        self.locusInput.addEventListener("keydown", function(ev) {
            if (ev.key==="Enter")
                self.search(self.locusInput.value.trim()).then(function(ok) {
                    if (!ok)
                        self.locusInput.style.outline = "2px solid #d33";
                });
            else
                self.locusInput.style.outline = "";
        });
        nav.querySelector(".cbTrkOut").addEventListener("click", function() { self.zoom(3); });
        nav.querySelector(".cbTrkIn").addEventListener("click", function() { self.zoom(1/3); });

        self.onMouseMove = function(ev) { self.mouseMove(ev); };
        self.onMouseUp = function(ev) { self.mouseUp(ev); };
        self.canvas.addEventListener("mousedown", function(ev) { self.mouseDown(ev, false); });
        self.ruler.addEventListener("mousedown", function(ev) { self.mouseDown(ev, true); });
        self.canvas.addEventListener("dblclick", function(ev) {
            var x = self.dataX(ev);
            if (x!==null)
                self.zoom(0.5, self.bpAt(x));
        });
        self.canvas.addEventListener("mousemove", function(ev) { self.hover(ev); });
        self.canvas.addEventListener("mouseleave", function() {
            self.guide.style.display = "none";
            self.hoverInteract(null);
            self.hoverBar(null, null);
        });
        self.scroller.addEventListener("wheel", function(ev) { self.wheel(ev); }, {passive: false});
        window.addEventListener("mousemove", self.onMouseMove);
        window.addEventListener("mouseup", self.onMouseUp);
        self.onKey = function(ev) {
            if (ev.key==="Escape")
                self.hidePopup();
        };
        document.addEventListener("keydown", self.onKey);

        if (opts.chromSizesUrl)
            self.chromSizesPromise = fetch(opts.chromSizesUrl).then(function(r) {
                return r.ok ? r.text() : "";
            }).then(function(text) {
                for (var line of text.split("\n")) {
                    var f = line.split("\t");
                    if (f.length >= 2)
                        self.chromSizes[f[0]] = parseInt(f[1]);
                }
            }).catch(function() {});
        else
            self.chromSizesPromise = Promise.resolve();

        // a gene is searched before any data is read: reading the start of chr1 first held up the requests
        // for the gene's region
        var loc = parseLocus(opts.locus || "chr1");
        self.holdLoad = !loc;
        self.setTracks(opts.tracks || []);
        self.resize();
        if (loc)
            self.goTo(loc.chr, loc.start, loc.end);
        else {
            self.goTo("chr1", 0, 1000000);
            self.search(opts.locus).then(function(ok) {
                self.holdLoad = false;
                if (!ok)
                    self.goTo("chr1", 0, 1000000);
                else
                    self.load();
            });
        }
    }

    function parseLocus(s) {
        /* chr1:1,000-2,000 -> {chr, start (0-based), end}, chr1 -> {chr} (the whole chromosome), else null */
        s = s.replace(/,/g, "").trim();
        var m = s.match(/^([^\s:]+):(\d+)-(\d+)$/);
        if (m)
            return {chr: m[1], start: Math.max(0, parseInt(m[2])-1), end: parseInt(m[3])};
        m = s.match(/^([^\s:]+):(\d+)$/);
        if (m)
            return {chr: m[1], start: Math.max(0, parseInt(m[2])-50), end: parseInt(m[2])+50};
        if (/^chr[\w.]+$/i.test(s))
            return {chr: s};
        return null;
    }

    View.prototype.chromSize = function(chr) {
        if (this.chromSizes[chr])
            return this.chromSizes[chr];
        for (var t of this.tracks)
            if (t.hdr && t.hdr.chromSizes[chr])
                return t.hdr.chromSizes[chr];
        return null;
    };

    View.prototype.setTracks = function(confs) {
        /* show these tracks, keep the data of tracks that were shown before. A config: {name, url, type: "wig" or
         * "annotation", "interact" or "barchart", height, color, autoscaleGroup, displayMode (COLLAPSED, SQUISHED, EXPANDED), order,
         * labelField, trixURL, features (in memory, [{chr, start, end}]), ranges (in memory, {chrom: [[start, end]]}), bars, barColors, unit, metric (type
         * "barchart"), autoHeight, maxHeight, minHeight}, other
         * keys are kept and passed back to onClick. */
        var old = {};
        for (var t of this.tracks)
            old[t.key] = t;
        var tracks = [];
        confs.forEach(function(conf, i) {
            var key = conf.url || ("mem:"+conf.name);
            var t = old[key] || {key: key, data: null, loading: null, error: null, hdr: null};
            t.conf = conf;
            t.pos = i;
            tracks.push(t);
        });
        // sorted by order, tracks without one keep their place after those with one
        tracks.sort(function(a, b) {
            var oa = a.conf.order===undefined ? 1e9 : a.conf.order;
            var ob = b.conf.order===undefined ? 1e9 : b.conf.order;
            return oa!==ob ? oa-ob : a.pos-b.pos;
        });
        for (var tr of tracks) {
            if (tr.conf.features && !tr.memIdx)
                tr.memIdx = indexFeatures(tr.conf.features);
            else if (tr.conf.ranges && !tr.memIdx)
                tr.memIdx = rangeIndex(tr.conf.ranges);
        }
        this.tracks = tracks;
        this.prefetch();
        this.load();
        this.draw();
    };

    View.prototype.prefetch = function() {
        /* read what does not depend on the position right away, also while a gene is searched: the file headers,
         * and for the gene track its search index and the root of its name index */
        for (var t of this.tracks) {
            var c = t.conf;
            if (!c.url)
                continue;
            var file = bbiFile(c.url);
            if (file.prefetched)
                continue;
            file.prefetched = true;
            if (c.trixURL)
                trixIndex(c.trixURL).catch(function() {});
            var isGene = c.trixURL || c.order===-1;
            file.header().then(function(h) {
                if (this.isGene && h.extraIndexes.length!==0)
                    return this.file.file.ensure([[h.extraIndexes[0].offset, cFirstRead]]);
            }.bind({file: file, isGene: isGene})).catch(function() {});
        }
    };

    function rangeIndex(ranges) {
        /* ranges: {chrom: [[start, end], ...]}, e.g. the million peaks of an ATAC dataset. Not copied: the ranges
         * of a chromosome are only sorted (a copy) if they are not sorted already, when it is first shown. */
        var cache = {};
        return {query: function(chrom, start, end) {
            var arr = ranges[chrom];
            if (!arr)
                return [];
            var ci = cache[chrom];
            if (!ci) {
                var sorted = true, maxLen = 0;
                for (var i=0; i<arr.length; i++) {
                    if (i!==0 && arr[i][0] < arr[i-1][0])
                        sorted = false;
                    maxLen = Math.max(maxLen, arr[i][1]-arr[i][0]);
                }
                if (!sorted)
                    arr = arr.slice().sort(function(a, b) { return a[0]-b[0]; });
                ci = cache[chrom] = {arr: arr, maxLen: maxLen};
            }
            // the first range that can reach the region
            var lo = 0, hi = ci.arr.length;
            var from = start-ci.maxLen;
            while (lo < hi) {
                var mid = (lo+hi) >> 1;
                if (ci.arr[mid][0] < from)
                    lo = mid+1;
                else
                    hi = mid;
            }
            var out = [];
            for (var j=lo; j<ci.arr.length && ci.arr[j][0] < end; j++)
                if (ci.arr[j][1] > start)
                    out.push({chrom: chrom, start: ci.arr[j][0], end: ci.arr[j][1], name: "", fields: null});
            return out;
        }};
    }

    function indexFeatures(features) {
        /* chrom -> features sorted by start */
        var idx = {};
        for (var f of features) {
            var c = f.chr || f.chrom;
            (idx[c] = idx[c] || []).push({chrom: c, start: f.start, end: f.end, name: f.name || "", fields: null});
        }
        for (var c2 in idx)
            idx[c2].sort(function(a, b) { return a.start-b.start; });
        return idx;
    }

    View.prototype.setHighlights = function(regions) {
        /* regions: [{chr, start, end}], drawn in orange behind the tracks */
        this.highlights = regions || [];
        this.draw();
    };

    View.prototype.getLocus = function() {
        return {chr: this.locus.chr, start: this.locus.start, end: this.locus.end};
    };

    View.prototype.locusText = function() {
        var l = this.locus;
        return l.chr+":"+prettyNum(l.start+1)+"-"+prettyNum(l.end);
    };

    View.prototype.goTo = function(chr, start, end) {
        /* show a region, kept within the chromosome. Without start and end the whole chromosome. */
        var size = this.chromSize(chr);
        if (start===undefined) {
            start = 0;
            end = size || 1000000;
        }
        var span = Math.max(cMinSpan, end-start);
        if (size && span > size)
            span = size;
        if (end-start < span) {
            var mid = (start+end)/2;
            start = mid-span/2;
            end = mid+span/2;
        }
        if (start < 0) {
            end -= start;
            start = 0;
        }
        if (size && end > size) {
            start = Math.max(0, start-(end-size));
            end = size;
        }
        this.locus = {chr: chr, start: Math.round(start), end: Math.round(end)};
        this.locusInput.value = this.locusText();
        this.locusInput.style.outline = "";
        this.hidePopup();
        this.draw();
        if (this.dragging || this.inWheel)
            this.throttleLoad();
        else
            this.load();
        if (this.opts.onLocusChange)
            this.opts.onLocusChange(this.getLocus());
    };

    View.prototype.zoom = function(factor, centerBp) {
        var l = this.locus;
        var center = centerBp===undefined ? (l.start+l.end)/2 : centerBp;
        var span = (l.end-l.start)*factor;
        // keep the position under the mouse where it is
        var frac = (center-l.start)/(l.end-l.start);
        this.goTo(l.chr, center-span*frac, center+span*(1-frac));
    };

    View.prototype.search = async function(query) {
        /* go to a position, a chromosome or a gene. Resolves to false if nothing was found. */
        if (!query)
            return false;
        var loc = parseLocus(query);
        if (loc && loc.start!==undefined) {
            this.goTo(loc.chr, loc.start, loc.end);
            return true;
        }
        if (loc) {
            await this.chromSizesPromise;
            if (this.chromSize(loc.chr)) {
                this.goTo(loc.chr);
                return true;
            }
        }
        // the gene track's search index first, then the name index of the other feature tracks, e.g. the
        // isoforms of a long-read hub, named like the isoforms of the dataset
        var cands = this.tracks.filter(function(t) { return t.conf.url && t.conf.type!=="wig"; });
        cands.sort(function(a, b) { return (b.conf.trixURL ? 1 : 0)-(a.conf.trixURL ? 1 : 0); });
        for (var t of cands) {
            try {
                var file = bbiFile(t.conf.url);
                var h = await file.header();
                if (!t.conf.trixURL && h.extraIndexes.length===0)
                    continue;
                var ids = t.conf.trixURL ? await trixSearch(t.conf.trixURL, query) : [query];
                for (var id of ids.slice(0, 5)) {
                    var feats = await file.findByName(h, id);
                    if (feats.length!==0) {
                        var f = feats[0];
                        var pad = Math.max(1000, Math.round((f.end-f.start)*0.05));
                        if (this.destroyed)
                            return false;
                        this.goTo(f.chrom, f.start-pad, f.end+pad);
                        return true;
                    }
                }
            } catch (e) {
                console.log("Gene search in "+t.conf.name+": "+e.message);
            }
        }
        return false;
    };

    View.prototype.resize = function() {
        var w = Math.max(200, this.div.clientWidth);
        this.width = w;
        this.dataW = w - cLabelW;
        this.draw();
    };

    View.prototype.destroy = function() {
        this.destroyed = true;
        window.removeEventListener("mousemove", this.onMouseMove);
        window.removeEventListener("mouseup", this.onMouseUp);
        document.removeEventListener("keydown", this.onKey);
        this.nav.remove();
        this.el.remove();
    };

    // ---- loading ----

    View.prototype.load = function() {
        /* read the data of all tracks for the current view, if they do not have it yet. One screen to the left and
         * right is read too, so panning a little needs nothing new. */
        var self = this;
        if (!self.dataW || self.holdLoad)
            return;
        var l = self.locus;
        var span = l.end-l.start;
        var bpp = span/self.dataW;
        for (var t of self.tracks) {
            if (t.memIdx || !t.conf.url)
                continue;
            self.loadTrack(t, l.chr, l.start, l.end, span, bpp);
        }
    };

    View.prototype.loadTrack = async function(t, chr, start, end, span, bpp) {
        var self = this;
        var file = bbiFile(t.conf.url);
        var h;
        try {
            h = t.hdr || await file.header();
        } catch (e) {
            t.error = e.message;
            self.draw();
            return;
        }
        t.hdr = h;
        var mode;
        if (h.isBigWig)
            mode = file.zoomFor(h, bpp);
        else
            mode = span > cBedMaxSpan ? Math.max(0, file.zoomFor(h, bpp)) : "bed";
        if (!h.isBigWig && mode!=="bed" && h.zooms.length===0)
            mode = "bed";
        var d = t.data;
        if (d && d.chr===chr && d.mode===mode && d.start <= start && d.end >= end)
            return;
        var want = chr+":"+mode+":"+start+"-"+end;
        if (t.loading && t.loading.chr===chr && t.loading.mode===mode && t.loading.start <= start && t.loading.end >= end)
            return;
        var size = self.chromSize(chr) || h.chromSizes[chr] || Infinity;
        var rStart = Math.max(0, start-span), rEnd = Math.min(size, end+span);
        var job = {chr: chr, mode: mode, start: rStart, end: rEnd, key: want};
        t.loading = job;
        t.error = null;
        self.draw();
        try {
            var items;
            if (mode==="bed")
                items = await file.readBed(h, chr, rStart, rEnd);
            else if (mode===-1)
                items = await file.readWig(h, chr, rStart, rEnd);
            else
                items = await file.readZoom(h, mode, chr, rStart, rEnd);
            if (t.loading!==job)
                return; // a newer region was asked for meanwhile
            t.data = {chr: chr, mode: mode, start: rStart, end: rEnd, items: items};
            t.loading = null;
        } catch (e) {
            if (t.loading!==job)
                return;
            t.loading = null;
            t.error = e.message;
            console.log("Track "+t.conf.name+": "+e.message);
        }
        if (!self.destroyed)
            self.draw();
    };

    // ---- drawing ----

    View.prototype.x = function(bp) {
        /* x in the data area for a position */
        var l = this.locus;
        return (bp-l.start)/(l.end-l.start)*this.dataW;
    };

    View.prototype.bpAt = function(x) {
        var l = this.locus;
        return l.start + x/this.dataW*(l.end-l.start);
    };

    View.prototype.trackItems = function(t) {
        /* the features or values of a track that are in view, null if there are none yet */
        var l = this.locus;
        if (t.memIdx) {
            if (t.memIdx.query)
                return t.memIdx.query(l.chr, l.start, l.end);
            var list = t.memIdx[l.chr] || [];
            return list.filter(function(f) { return f.end > l.start && f.start < l.end; });
        }
        var d = t.data;
        if (!d || d.chr!==l.chr)
            return null;
        return d.items.filter(function(f) { return f.end > l.start && f.start < l.end; });
    };

    View.prototype.isDensity = function(t) {
        return t.conf.type!=="wig" && t.data && t.data.mode!=="bed" && !t.memIdx;
    };

    View.prototype.layoutTrack = function(t, items) {
        /* the height of a track and, for features, their rows */
        var c = t.conf;
        if (c.type==="wig" || this.isDensity(t)) {
            t.rows = null;
            if (this.isDense(t))
                return 11;
            return c.type==="wig" ? (c.height || 30) : 25;
        }
        if (c.type==="interact") {
            t.rows = null;
            return c.height || 60;
        }
        var mode = c.type==="barchart" ? "EXPANDED" : (c.displayMode || "COLLAPSED");
        if (mode==="COLLAPSED" || !items) {
            t.rows = null;
            t.rowH = c.height || 25;
            return c.height || 25;
        }
        // squished and expanded: features in rows so they do not overlap, with some space for the labels
        var bpp = (this.locus.end-this.locus.start)/this.dataW;
        var gap = (mode==="EXPANDED" ? 60 : 3)*bpp;
        var rowEnds = [];
        var rows = [];
        var sorted = items.slice().sort(function(a, b) { return a.start-b.start; });
        var self = this;
        function extent(f) {
            /* [start, end] in bp that the feature takes up: a bar chart can be wider than its gene, and its label */
            if (c.type!=="barchart")
                return [f.start, f.end+gap];
            var ch = self.chartBox(t, f);
            var lw = self.featLabel(t, f).length*6;
            var mid = ch.x0+ch.w/2;
            var px1 = Math.min(ch.x0, self.x(f.start), mid-lw/2), px2 = Math.max(ch.x0+ch.w, self.x(f.end), mid+lw/2);
            return [self.bpAt(px1), self.bpAt(px2+6)];
        }
        for (var f of sorted) {
            var ext = extent(f);
            var r = 0;
            while (r < rowEnds.length && rowEnds[r] > ext[0])
                r++;
            rowEnds[r] = ext[1];
            (rows[r] = rows[r] || []).push(f);
        }
        t.rows = rows;
        t.rowH = c.type==="barchart" ? cBarH+18 : (mode==="EXPANDED" ? 24 : 6);
        var h = rows.length*t.rowH + 4;
        if (c.autoHeight)
            return Math.max(c.minHeight || 20, Math.min(c.maxHeight || 500, h));
        return Math.max(c.height || 25, Math.min(h, c.maxHeight || 500));
    };

    View.prototype.draw = function() {
        /* draw everything, at most once per animation frame */
        var self = this;
        if (self.drawPending || self.destroyed)
            return;
        self.drawPending = true;
        requestAnimationFrame(function() {
            self.drawPending = false;
            if (!self.destroyed)
                self.drawNow();
        });
    };

    View.prototype.drawNow = function() {
        var self = this;
        var dpr = window.devicePixelRatio || 1;
        var w = self.width;
        // layout and autoscale groups
        var groupMax = {};
        var y = 0;
        var heights = [];
        for (var t of self.tracks) {
            var items = self.trackItems(t);
            t.items = items;
            var h = self.layoutTrack(t, items);
            t.y = y;
            t.h = h;
            y += h + 1;
            if ((t.conf.type==="wig" || self.isDensity(t)) && items) {
                t.pix = self.pixelValues(items, t.conf.type==="wig" ? "value" : "max");
                var g = t.conf.autoscaleGroup || t.key;
                var mx = 0, mn = 0;
                for (var v of t.pix)
                    if (!isNaN(v)) {
                        if (v > mx) mx = v;
                        if (v < mn) mn = v;
                    }
                var cur = groupMax[g] || {max: 0, min: 0};
                groupMax[g] = {max: Math.max(cur.max, mx), min: Math.min(cur.min, mn)};
            }
            heights.push(h);
        }
        for (var fg in self.fixedScale)
            groupMax[fg] = {max: self.fixedScale[fg], min: 0, fixed: true};
        var totalH = Math.max(y, 20);

        // the ruler
        var r = self.ruler;
        r.width = w*dpr;
        r.height = cRulerH*dpr;
        r.style.width = w+"px";
        r.style.height = cRulerH+"px";
        var rc = r.getContext("2d");
        rc.setTransform(dpr, 0, 0, dpr, 0, 0);
        rc.clearRect(0, 0, w, cRulerH);
        self.drawHighlights(rc, cRulerH);
        self.drawRuler(rc);

        var c = self.canvas;
        c.width = w*dpr;
        c.height = totalH*dpr;
        c.style.width = w+"px";
        c.style.height = totalH+"px";
        var ctx = c.getContext("2d");
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        ctx.clearRect(0, 0, w, totalH);
        self.drawHighlights(ctx, totalH);
        for (var tr of self.tracks) {
            ctx.save();
            ctx.translate(0, tr.y);
            self.drawTrack(ctx, tr, groupMax[tr.conf.autoscaleGroup || tr.key]);
            ctx.restore();
            ctx.fillStyle = "#eee";
            ctx.fillRect(0, tr.y+tr.h, w, 1);
        }
        if (self.tracks.length===0) {
            ctx.fillStyle = "#888";
            ctx.fillText("No tracks shown.", cLabelW+8, 14);
        }
    };

    View.prototype.drawHighlights = function(ctx, h) {
        var l = this.locus;
        ctx.fillStyle = "rgba(255, 140, 0, 0.25)";
        for (var hl of this.highlights) {
            if (hl.chr!==l.chr || hl.end <= l.start || hl.start >= l.end)
                continue;
            var x1 = Math.max(0, this.x(hl.start)), x2 = Math.min(this.dataW, this.x(hl.end));
            ctx.fillRect(cLabelW+x1, 0, Math.max(2, x2-x1), h);
        }
    };

    View.prototype.drawRuler = function(ctx) {
        var l = this.locus;
        var span = l.end-l.start;
        ctx.fillStyle = "#222";
        ctx.font = "bold 12px sans-serif";
        ctx.textBaseline = "middle";
        ctx.fillText(l.chr, 6, 10);
        ctx.font = "11px sans-serif";
        ctx.fillStyle = "#666";
        ctx.fillText(spanText(span), 6, 22);
        // a tick about every 100 pixels, at a round number
        var raw = span/this.dataW*100;
        var p10 = Math.pow(10, Math.floor(Math.log10(raw)));
        var step = [1, 2, 5, 10].map(function(m) { return m*p10; }).find(function(s) { return s >= raw; });
        var unit = step >= 1e6 ? [1e6, " Mb"] : (step >= 1e3 ? [1e3, " kb"] : [1, ""]);
        ctx.strokeStyle = "#888";
        ctx.fillStyle = "#444";
        ctx.textAlign = "center";
        ctx.beginPath();
        ctx.moveTo(cLabelW, cRulerH-1.5);
        ctx.lineTo(cLabelW+this.dataW, cRulerH-1.5);
        for (var pos = Math.ceil(l.start/step)*step; pos <= l.end; pos += step) {
            var x = cLabelW + Math.round(this.x(pos))+0.5;
            ctx.moveTo(x, cRulerH-7);
            ctx.lineTo(x, cRulerH-1);
            var txt = unit[0]===1 ? prettyNum(pos) : (pos/unit[0]).toLocaleString("en-US", {maximumFractionDigits: 3})+unit[1];
            if (x > cLabelW+20 && x < this.width-20)
                ctx.fillText(txt, x, 10);
        }
        ctx.stroke();
        ctx.textAlign = "start";
        if (this.rulerSel) {
            var s = this.rulerSel;
            ctx.fillStyle = "rgba(60, 110, 200, 0.3)";
            ctx.fillRect(cLabelW+Math.min(s.x1, s.x2), 0, Math.abs(s.x2-s.x1), cRulerH);
        }
    };

    View.prototype.pixelValues = function(items, key) {
        /* per pixel of the data area, the highest value of the items there (NaN: none) */
        var out = new Float32Array(Math.max(1, Math.ceil(this.dataW)));
        out.fill(NaN);
        for (var it of items) {
            var x1 = Math.floor(this.x(it.start)), x2 = Math.max(x1+1, Math.ceil(this.x(it.end)));
            x1 = Math.max(0, x1);
            x2 = Math.min(out.length, x2);
            var v = it[key];
            for (var x=x1; x<x2; x++)
                if (isNaN(out[x]) || v > out[x])
                    out[x] = v;
        }
        return out;
    };

    function trackColor(conf, def) {
        return conf.color || def;
    }

    View.prototype.drawTrack = function(ctx, t, scale) {
        var c = t.conf;
        var h = t.h;
        // the name column
        ctx.font = this.isDense(t) ? "10px sans-serif" : "11px sans-serif";
        ctx.textBaseline = "middle";
        ctx.fillStyle = "#222";
        var name = c.name || "";
        while (name.length > 3 && ctx.measureText(name).width > cLabelW-10)
            name = name.slice(0, -2);
        if (name!==(c.name || ""))
            name = name.slice(0, -1)+"…";
        ctx.fillText(name, 6, Math.min(h/2, 12));
        ctx.save();
        ctx.beginPath();
        ctx.rect(cLabelW, 0, this.dataW, h);
        ctx.clip();
        ctx.translate(cLabelW, 0);
        if (t.error) {
            ctx.fillStyle = "#c33";
            ctx.fillText("Could not load: "+t.error, 6, Math.min(h/2, 12));
        } else if (t.items===null) {
            ctx.fillStyle = "#999";
            ctx.fillText("Loading...", 6, Math.min(h/2, 12));
        } else if (c.type==="wig" || this.isDensity(t))
            this.drawWig(ctx, t, scale);
        else if (c.type==="interact")
            this.drawInteract(ctx, t);
        else if (c.type==="barchart")
            this.drawBarChart(ctx, t);
        else
            this.drawFeatures(ctx, t);
        ctx.restore();
        if (c.type==="barchart" && t.barMax!==undefined && !this.isDensity(t) && t.items) {
            ctx.fillStyle = "#777";
            ctx.font = "10px sans-serif";
            var fx = this.fixedScale[t.key];
            ctx.fillText("0 - "+scaleText(fx || t.barMax)+(c.unit ? " "+c.unit : "")+(fx ? " (log, fixed)" : " (log)"), 6, 24);
        }
        if ((c.type==="wig" || this.isDensity(t)) && scale && t.items && !this.isDense(t)) {
            ctx.fillStyle = "#777";
            ctx.font = "10px sans-serif";
            var lab = "0 - "+scaleText(scale.max)+(scale.fixed ? " (fixed)" : "");
            if (this.isDensity(t))
                lab = "zoom in for items";
            ctx.fillText(lab, 6, Math.min(h-6, 24));
        }
    };

    View.prototype.isDense = function(t) {
        /* a signal track drawn as a thin band, darker where the signal is higher. The user's choice, else the
         * config's displayMode DENSE */
        if (t.conf.type!=="wig")
            return false;
        return t.mode ? t.mode==="dense" : t.conf.displayMode==="DENSE";
    };

    View.prototype.groupScaleMax = function(g) {
        /* the highest value in view of the signal tracks of autoscale group g, 1 if none */
        var mx = 0;
        for (var t of this.tracks)
            if ((t.conf.autoscaleGroup || t.key)===g && t.pix)
                for (var v of t.pix)
                    if (v > mx)
                        mx = v;
        return mx || 1;
    };

    View.prototype.labelMenu = function(t, ev) {
        /* a click on a track name: for signal tracks, the choice between a graph and dense, and the scale. For bar
         * charts the scale. */
        if (!t || (t.conf.type!=="wig" && t.conf.type!=="barchart")) {
            this.hidePopup();
            return;
        }
        var self = this;
        var isBar = t.conf.type==="barchart";
        var dense = self.isDense(t);
        var g = isBar ? t.key : (t.conf.autoscaleGroup || t.key);
        var fixed = self.fixedScale[g];
        var nGroup = isBar ? 1 : self.tracks.filter(function(tr) { return (tr.conf.autoscaleGroup || tr.key)===g; }).length;
        var curMax = isBar ? (t.barMax || 1) : self.groupScaleMax(g);
        function opt2(val, label, on) {
            return "<label style='display:block; cursor:pointer'><input type=radio name=cbTrkScale value="+val+
                (on ? " checked" : "")+"> "+label+"</label>";
        }
        function opt(val, label, on) {
            return "<label style='display:block; cursor:pointer'><input type=radio name=cbTrkMode value="+val+
                (on ? " checked" : "")+"> "+label+"</label>";
        }
        self.placePopup("<b>"+esc(t.conf.name)+"</b>"+(isBar ? "<br>" : 
            opt("full", "Graph", !dense)+
            opt("dense", "Dense: a thin band, darker where the signal is higher", dense)+
            "<label style='display:block; cursor:pointer; margin-top:4px; color:#555'><input type=checkbox class=cbTrkAll> "+
            "Apply to all signal tracks</label>"+
            "<hr style='margin:4px 0'>")+"<b>Scale</b>"+(isBar ? " <span style='color:#777'>(log)</span>" : "")+
            opt2("auto", "Auto: the highest value in view", fixed===undefined)+
            "<label style='display:block; cursor:pointer'><input type=radio name=cbTrkScale value=fixed"+
            (fixed!==undefined ? " checked" : "")+"> Fixed: 0 to <input type=number class=cbTrkMax min=0 step=any "+
            "style='width:70px' value='"+esc(String(+(fixed!==undefined ? fixed : curMax).toPrecision(4)))+"'></label>"+
            "<span style='color:#777'>"+(nGroup > 1 ? "For all "+nGroup+" tracks that share this scale." : "")+"</span>", ev);
        var p = self.popup;
        function setScale() {
            var on = p.querySelector("input[name=cbTrkScale][value=fixed]").checked;
            var v = parseFloat(p.querySelector(".cbTrkMax").value);
            if (on && v > 0)
                self.fixedScale[g] = v;
            else
                delete self.fixedScale[g];
            self.draw();
        }
        p.querySelectorAll("input[name=cbTrkScale]").forEach(function(inp) { inp.addEventListener("change", setScale); });
        p.querySelector(".cbTrkMax").addEventListener("input", function() {
            p.querySelector("input[name=cbTrkScale][value=fixed]").checked = true;
            setScale();
        });
        if (isBar)
            return;
        p.querySelectorAll("input[name=cbTrkMode]").forEach(function(inp) {
            inp.addEventListener("change", function() {
                var all = p.querySelector(".cbTrkAll").checked;
                for (var tr of self.tracks)
                    if (tr===t || (all && tr.conf.type==="wig"))
                        tr.mode = inp.value;
                self.draw();
            });
        });
        p.querySelector(".cbTrkAll").addEventListener("change", function() {
            if (!this.checked)
                return;
            var mode = self.isDense(t) ? "dense" : "full";
            for (var tr of self.tracks)
                if (tr.conf.type==="wig")
                    tr.mode = mode;
            self.draw();
        });
    };

    var cDenseSteps = 50;

    function densePalette(color) {
        /* cDenseSteps+1 colors for a dense track: from near white over the track color (at 60% of the scale) to the
         * track color at half its brightness, so light colors (yellow) still show the highest signal */
        var c = document.createElement("canvas").getContext("2d");
        c.fillStyle = color;
        var hex = c.fillStyle; // the browser's #rrggbb for any CSS color
        var rgb = /^#[0-9a-f]{6}$/i.test(hex) ? [1, 3, 5].map(function(i) { return parseInt(hex.substr(i, 2), 16); }) : [60, 60, 140];
        var pal = [];
        for (var i=0; i<=cDenseSteps; i++) {
            var f = i/cDenseSteps, out;
            if (f <= 0.6) {
                var a = 0.08+0.92*f/0.6;
                out = rgb.map(function(v) { return Math.round(255+(v-255)*a); });
            } else {
                var d = 1-0.5*(f-0.6)/0.4;
                out = rgb.map(function(v) { return Math.round(v*d); });
            }
            pal.push("rgb("+out.join(",")+")");
        }
        return pal;
    }

    View.prototype.drawDense = function(ctx, t, scale) {
        /* the signal as a band, darker where it is higher, see densePalette() */
        var pix = t.pix;
        if (!pix)
            return;
        var max = scale && scale.max > 0 ? scale.max : 1;
        var color = trackColor(t.conf, "rgb(60, 60, 140)");
        if (!t.densePal || t.densePalFor!==color) {
            t.densePal = densePalette(color);
            t.densePalFor = color;
        }
        for (var x=0; x<pix.length; x++) {
            var v = pix[x];
            if (isNaN(v) || v <= 0)
                continue;
            ctx.fillStyle = t.densePal[Math.round(Math.min(1, v/max)*cDenseSteps)];
            ctx.fillRect(x, 0, 1, t.h-1);
        }
    };

    View.prototype.drawWig = function(ctx, t, scale) {
        if (this.isDense(t))
            return this.drawDense(ctx, t, scale);
        var h = t.h;
        var pix = t.pix;
        if (!pix)
            return;
        var max = scale && scale.max > 0 ? scale.max : 1;
        var min = scale ? scale.min : 0;
        var range = max-min;
        var base = h - 1 - (0-min)/range*(h-2);
        var color = trackColor(t.conf, "rgb(60, 60, 140)");
        ctx.fillStyle = color;
        for (var x=0; x<pix.length; x++) {
            var v = pix[x];
            if (isNaN(v) || v===0)
                continue;
            var yv = Math.max(1, Math.min(h-1, h - 1 - (v-min)/range*(h-2)));
            ctx.fillRect(x, Math.min(yv, base), 1, Math.max(1, Math.abs(base-yv)));
            if (v > max) {
                // above a fixed scale: marked at the top, like the Genome Browser
                ctx.fillStyle = "rgb(255, 0, 255)";
                ctx.fillRect(x, 0, 1, 2);
                ctx.fillStyle = color;
            }
        }
    };

    View.prototype.featLabel = function(t, f) {
        /* the label of a feature: the labelField of the track if the file has it, else the name */
        var lf = t.conf.labelField;
        if (lf && lf!=="name" && t.hdr && t.hdr.fields && f.fields) {
            var i = t.hdr.fields.indexOf(lf);
            if (i!==-1 && f.fields[i])
                return f.fields[i];
        }
        return f.name || "";
    };

    View.prototype.drawFeatures = function(ctx, t) {
        var c = t.conf;
        var mode = c.displayMode || "COLLAPSED";
        var self = this;
        var color = c.color;
        ctx.font = "10px sans-serif";
        ctx.textBaseline = "top";
        ctx.textAlign = "center";
        if (t.rows) {
            var featH = mode==="EXPANDED" ? 10 : 4;
            t.rows.forEach(function(row, ri) {
                var y = 2 + ri*t.rowH;
                var lastLabelEnd = -Infinity;
                for (var f of row) {
                    self.drawFeature(ctx, f, y, featH, color || f.rgb || "rgb(0, 0, 150)");
                    if (mode==="EXPANDED")
                        lastLabelEnd = self.drawLabel(ctx, t, f, y+featH+1, lastLabelEnd);
                }
            });
        } else {
            // collapsed: all features on one line, labels under it where there is room
            var featH2 = Math.min(10, t.h-4);
            var withLabels = t.h >= 30;
            var y2 = withLabels ? 4 : Math.round((t.h-featH2)/2);
            var lastEnd = -Infinity;
            for (var f2 of t.items)
                self.drawFeature(ctx, f2, y2, featH2, color || f2.rgb || "rgb(0, 0, 150)");
            if (withLabels)
                for (var f3 of t.items)
                    lastEnd = self.drawLabel(ctx, t, f3, y2+featH2+2, lastEnd);
        }
        ctx.textAlign = "start";
    };

    View.prototype.drawLabel = function(ctx, t, f, y, lastEnd) {
        /* draw the label of a feature under it, unless it would overlap the one before. Returns where it ends. */
        var label = this.featLabel(t, f);
        if (!label)
            return lastEnd;
        var x1 = Math.max(0, this.x(f.start)), x2 = Math.min(this.dataW, this.x(f.end));
        var mid = (x1+x2)/2;
        var tw = ctx.measureText(label).width;
        if (mid-tw/2 < lastEnd+4)
            return lastEnd;
        ctx.fillStyle = "#333";
        ctx.fillText(label, mid, y);
        return mid+tw/2;
    };

    View.prototype.drawFeature = function(ctx, f, y, h, color) {
        var self = this;
        var x1 = this.x(f.start), x2 = this.x(f.end);
        ctx.fillStyle = color;
        ctx.strokeStyle = color;
        var mid = y+h/2;
        if (!f.exons || f.exons.length===0) {
            var thick = f.thickStart!==undefined && f.thickEnd > f.thickStart;
            if (thick && (f.thickStart > f.start || f.thickEnd < f.end)) {
                ctx.fillRect(x1, mid-h/4, Math.max(1, x2-x1), h/2);
                var tx1 = this.x(f.thickStart), tx2 = this.x(f.thickEnd);
                ctx.fillRect(tx1, y, Math.max(1, tx2-tx1), h);
            } else
                ctx.fillRect(x1, y, Math.max(1, x2-x1), h);
            return;
        }
        // the intron line, with arrows for the strand where there is room
        ctx.fillRect(x1, Math.floor(mid), Math.max(1, x2-x1), 1);
        if ((f.strand==="+" || f.strand==="-") && h >= 6 && x2-x1 > 30) {
            var dir = f.strand==="+" ? 1 : -1;
            ctx.beginPath();
            var from = Math.max(x1, -10), to = Math.min(x2, this.dataW+10);
            for (var ax = from+10; ax < to-5; ax += 25) {
                ctx.moveTo(ax-2*dir, mid-2.5);
                ctx.lineTo(ax+1*dir, mid);
                ctx.lineTo(ax-2*dir, mid+2.5);
            }
            ctx.lineWidth = 1;
            ctx.stroke();
        }
        var ts = f.thickStart, te = f.thickEnd;
        for (var ex of f.exons) {
            var ex1 = self.x(ex[0]), ex2 = self.x(ex[1]);
            // UTR thin, coding part full height
            ctx.fillRect(ex1, mid-h/4, Math.max(1, ex2-ex1), h/2);
            if (ts!==undefined && te > ts) {
                var cs = Math.max(ex[0], ts), ce = Math.min(ex[1], te);
                if (ce > cs)
                    ctx.fillRect(self.x(cs), y, Math.max(1, self.x(ce)-self.x(cs)), h);
            }
        }
    };

    // ---- bigInteract: arcs between two regions ----

    function fieldColor(s) {
        /* a color of an interact item: r,g,b, #rrggbb or a name. null for none (0 or empty). */
        if (!s || s==="0" || s===".")
            return null;
        return /^\d+,\d+,\d+$/.test(s) ? "rgb("+s+")" : s;
    }

    View.prototype.interactEnds = function(t, f) {
        /* {s1, e1, s2, e2, other} of an interact item: the two regions, other: the chromosome of the end that is not
         * on this one, for links between chromosomes */
        var fl = f.fields, fi = t.hdr && t.hdr.fields;
        function col(name, def) {
            var i = fi ? fi.indexOf(name) : -1;
            return fl[i!==-1 ? i : def];
        }
        var sc = col("sourceChrom", 8), tc = col("targetChrom", 13);
        var e = {s1: parseInt(col("sourceStart", 9)), e1: parseInt(col("sourceEnd", 10)),
            s2: parseInt(col("targetStart", 14)), e2: parseInt(col("targetEnd", 15)), other: null,
            color: fieldColor(col("color", 7))};
        if (sc!==tc)
            e.other = sc===f.chrom ? tc : sc;
        if (e.other && sc!==f.chrom) { // only the target is on this chromosome
            e.s1 = e.s2;
            e.e1 = e.e2;
        }
        return e;
    };

    View.prototype.interactFocus = function(t) {
        /* the items to emphasize: the ones under the mouse, else the ones touching a highlighted region (the peaks
         * the cells are colored by). null if none. */
        if (t.hoverItems && t.hoverItems.length!==0) {
            var cur = new Set(t.items);
            var hov = new Set(t.hoverItems.filter(function(f) { return cur.has(f); }));
            if (hov.size!==0)
                return hov;
        }
        var l = this.locus, hls = this.highlights.filter(function(hl) { return hl.chr===l.chr; });
        if (hls.length===0)
            return null;
        var self = this, out = new Set();
        function touches(s, e) {
            return hls.some(function(hl) { return s <= hl.end && e >= hl.start; });
        }
        for (var f of t.items) {
            var e = self.interactEnds(t, f);
            if (touches(e.s1, e.e1) || (!e.other && touches(e.s2, e.e2)))
                out.add(f);
        }
        return out.size!==0 ? out : null;
    };

    View.prototype.drawInteract = function(ctx, t) {
        /* links with both ends in view: arcs, higher for longer links. Links with one end in view: a short hook
         * from that end towards the other one, with the number of such links at each edge. With a focus (the mouse
         * or the peaks the cells are colored by), its links are orange and the others faint. Links are more
         * opaque the higher their value. */
        var base = t.h-4, maxH = base-12; // room for the counts at the top
        var self = this, w = self.dataW;
        var fi = t.hdr && t.hdr.fields, vi = fi ? fi.indexOf("value") : -1;
        var vals = vi===-1 ? [] : t.items.map(function(f) { return parseFloat(f.fields[vi]); }).filter(isFinite);
        var vMin = Math.min.apply(null, vals), vMax = Math.max.apply(null, vals);
        function strength(f) {
            if (vals.length===0 || vMax <= vMin)
                return 0.7;
            var v = parseFloat(f.fields[vi]);
            return isFinite(v) ? 0.25+0.65*(v-vMin)/(vMax-vMin) : 0.7;
        }
        var focus = self.interactFocus(t);
        var nLeft = 0, nRight = 0;
        var later = [];
        function drawOne(f, e, inFocus) {
            var color = inFocus ? "rgb(230, 115, 0)" : (e.color || t.conf.color || "rgb(0, 0, 150)");
            ctx.strokeStyle = color;
            ctx.fillStyle = color;
            ctx.lineWidth = inFocus ? 2 : 1;
            ctx.globalAlpha = inFocus ? 1 : (focus ? 0.12 : strength(f));
            var a1 = self.x((e.s1+e.e1)/2), a2 = self.x((e.s2+e.e2)/2);
            var in1 = a1 >= 0 && a1 <= w, in2 = !e.other && a2 >= 0 && a2 <= w;
            if (in1)
                ctx.fillRect(self.x(e.s1), base, Math.max(1, self.x(e.e1)-self.x(e.s1)), 3);
            if (in2)
                ctx.fillRect(self.x(e.s2), base, Math.max(1, self.x(e.e2)-self.x(e.s2)), 3);
            f._arc = null;
            ctx.beginPath();
            if (e.other) {
                // a link to another chromosome: a dashed stub
                ctx.setLineDash([3, 2]);
                ctx.moveTo(a1, base);
                ctx.lineTo(a1, Math.max(2, base-15));
                ctx.stroke();
                ctx.setLineDash([]);
            } else if (in1 && in2) {
                var cx = (a1+a2)/2, rx = Math.max(0.5, Math.abs(a2-a1)/2);
                var ry = Math.max(3, maxH*Math.sqrt(Math.min(1, 2*rx/w)));
                f._arc = {cx: cx, rx: rx, ry: ry, base: base};
                ctx.ellipse(cx, base, rx, ry, 0, Math.PI, 2*Math.PI);
                ctx.stroke();
            } else if (in1 || in2) {
                // the other end is off screen: a hook towards it
                var a = in1 ? a1 : a2, dir = (in1 ? a2 : a1) > a ? 1 : -1;
                var len = Math.min(30, dir > 0 ? w-a : a);
                ctx.moveTo(a, base);
                ctx.quadraticCurveTo(a, base-maxH*0.6, a+dir*Math.max(len, 4), base-maxH*0.6);
                ctx.stroke();
            }
            ctx.globalAlpha = 1;
            ctx.lineWidth = 1;
        }
        for (var f of t.items) {
            var e = self.interactEnds(t, f);
            if (!e.other) {
                var a1 = self.x((e.s1+e.e1)/2), a2 = self.x((e.s2+e.e2)/2);
                var in1 = a1 >= 0 && a1 <= w, in2 = a2 >= 0 && a2 <= w;
                if (!in1 && !in2) {
                    f._arc = null;
                    continue; // both ends off screen
                }
                if (in1!==in2) {
                    if ((in1 ? a2 : a1) < 0) nLeft++;
                    else nRight++;
                }
            }
            if (focus && focus.has(f))
                later.push([f, e]);
            else
                drawOne(f, e, false);
        }
        for (var fe of later)
            drawOne(fe[0], fe[1], true);
        // the number of links that leave the view on each side
        ctx.font = "10px sans-serif";
        ctx.fillStyle = "#777";
        ctx.textBaseline = "top";
        if (nLeft) {
            ctx.textAlign = "left";
            ctx.fillText("◀ "+nLeft, 3, 1);
        }
        if (nRight) {
            ctx.textAlign = "right";
            ctx.fillText(nRight+" ▶", w-3, 1);
        }
        ctx.textAlign = "left";
    };

    View.prototype.interactHits = function(t, x, y) {
        /* the items whose arc or ends are under the mouse, x and y in the track, the closest first */
        var self = this;
        var out = [];
        for (var f of t.items || []) {
            var e = self.interactEnds(t, f);
            var nearEnd = y >= t.h-10 && [[e.s1, e.e1], [e.s2, e.e2]].some(function(r, i) {
                return (i===0 || !e.other) && x >= self.x(r[0])-3 && x <= self.x(r[1])+3;
            });
            var a = f._arc;
            var dist = nearEnd ? Math.abs(t.h-4-y) : Infinity;
            if (a && Math.abs(x-a.cx) <= a.rx+2) {
                var d = Math.min(1, Math.abs(x-a.cx)/a.rx);
                dist = Math.min(dist, Math.abs(a.base-a.ry*Math.sqrt(1-d*d) - y));
            }
            if (dist <= 4)
                out.push({f: f, dist: dist});
        }
        out.sort(function(a, b) { return a.dist-b.dist; });
        return out.map(function(o) { return o.f; });
    };

    // ---- bigBarChart: a bar chart per gene ----

    var cBarH = 40;     // height of the bars
    var cBarMaxW = 10;  // the widest bar, in pixels

    View.prototype.barValues = function(t, f) {
        if (!f._vals) {
            var i = t.hdr && t.hdr.fields ? t.hdr.fields.indexOf("expScores") : -1;
            var s = f.fields[i!==-1 ? i : 7] || "";
            f._vals = s.split(",").filter(function(v) { return v!==""; }).map(Number);
        }
        return f._vals;
    };

    View.prototype.chartBox = function(t, f) {
        /* {x0, w, n} of a gene's chart: over the part of the gene in view, one to cBarMaxW pixels per bar */
        var n = this.barValues(t, f).length || 1;
        var vx1 = Math.max(this.x(f.start), 0), vx2 = Math.min(this.x(f.end), this.dataW);
        var w = Math.max(n, Math.min(vx2-vx1, n*cBarMaxW));
        return {x0: (vx1+vx2)/2 - w/2, w: w, n: n};
    };

    View.prototype.drawBarChart = function(ctx, t) {
        /* each gene's chart over the part of the gene in view, at least one pixel and at most cBarMaxW per bar,
         * the gene's extent under it and its name below. One log scale for all charts in view. */
        var self = this;
        var c = t.conf;
        var colors = c.barColors || [];
        var max = 0;
        for (var f of t.items)
            for (var v of self.barValues(t, f))
                if (v > max)
                    max = v;
        t.barMax = max; // the highest value in view, the scale of the menu starts there
        var fixed = self.fixedScale[t.key];
        if (fixed)
            max = fixed;
        // log10(x+1), like the Genome Browser's bar charts, so a gene with low values next to a high one still shows
        var top = Math.log10(max+1) || 1;
        ctx.font = "10px sans-serif";
        ctx.textBaseline = "top";
        ctx.textAlign = "center";
        (t.rows || []).forEach(function(row, ri) {
            var y = 2 + ri*t.rowH;
            var lastLabelEnd = -Infinity;
            for (var f of row) {
                var vals = self.barValues(t, f);
                var ch = self.chartBox(t, f);
                var n = ch.n, x0 = ch.x0, bw = ch.w/n;
                var gx1 = self.x(f.start), gx2 = self.x(f.end);
                f._chart = {x0: x0, bw: bw, n: n};
                for (var i=0; i<vals.length; i++) {
                    var bh = Math.min(cBarH, Math.log10(vals[i]+1)/top*cBarH);
                    if (bh <= 0)
                        continue;
                    ctx.fillStyle = colors[i] || "#888";
                    ctx.fillRect(x0+i*bw, y+cBarH-bh, Math.max(1, bw > 3 ? bw-1 : bw), Math.max(1, bh));
                    if (vals[i] > max) {
                        // above a fixed scale
                        ctx.fillStyle = "rgb(255, 0, 255)";
                        ctx.fillRect(x0+i*bw, y, Math.max(1, bw > 3 ? bw-1 : bw), 2);
                    }
                }
                var hb = t.hoverBar;
                if (hb && hb.f===f && hb.i < vals.length) {
                    // the bar under the mouse, outlined from the axis to the top of the chart
                    ctx.strokeStyle = "#222";
                    ctx.lineWidth = 1;
                    ctx.strokeRect(x0+hb.i*bw-0.5, y-0.5, Math.max(2, bw > 3 ? bw-1 : bw)+1, cBarH+1);
                }
                ctx.fillStyle = "#999";
                ctx.fillRect(gx1, y+cBarH+2, Math.max(1, gx2-gx1), 2);
                lastLabelEnd = self.drawLabel(ctx, t, f, y+cBarH+5, lastLabelEnd);
            }
        });
        ctx.textAlign = "start";
    };

    View.prototype.barChartPopup = function(t, f, barIdx) {
        /* the bar under the mouse and the categories with the highest values */
        var c = t.conf;
        var bars = c.bars || [];
        var vals = this.barValues(t, f);
        var unit = (c.metric ? c.metric+" " : "")+(c.unit || "");
        var h = [];
        function line(i) {
            var s = "<span style='display:inline-block; width:9px; height:9px; margin-right:4px; background:"+
                esc(c.barColors && c.barColors[i] || "#888")+"'></span>"+esc(bars[i] || "bar "+(i+1))+": "+
                esc(+vals[i].toPrecision(4));
            return "<br>"+(i===barIdx ? "<b>"+s+"</b> <span style='color:#777'>(clicked)</span>" : s);
        }
        var order = vals.map(function(v, i) { return i; }).sort(function(a, b) { return vals[b]-vals[a]; });
        h.push("<br><span style='color:#777'>Highest"+(unit ? " ("+esc(unit.trim())+")" : "")+":</span>");
        var top = order.slice(0, 8).filter(function(i) { return vals[i]!==0; });
        for (var i of top)
            h.push(line(i));
        if (barIdx!==undefined && barIdx < vals.length && top.indexOf(barIdx)===-1)
            h.push("<br>..."+line(barIdx));
        return h.join("");
    };

    // ---- mouse ----

    View.prototype.dataX = function(ev) {
        /* x of the mouse in the data area, null over the name column */
        var rect = this.canvas.getBoundingClientRect();
        var x = ev.clientX-rect.left-cLabelW;
        return x < 0 ? null : x;
    };

    View.prototype.mouseDown = function(ev, onRuler) {
        if (ev.button!==0)
            return;
        var rect = (onRuler ? this.ruler : this.canvas).getBoundingClientRect();
        var x = ev.clientX-rect.left-cLabelW;
        if (x < 0) {
            if (!onRuler)
                this.labelMenu(this.trackAt(ev.clientY-rect.top), ev);
            return;
        }
        ev.preventDefault();
        this.dragging = {startX: ev.clientX, startY: ev.clientY, locus: this.getLocus(), moved: false, ruler: onRuler,
            x0: x, ev: ev};
        if (onRuler)
            this.rulerSel = {x1: x, x2: x};
        else
            this.canvas.style.cursor = "grabbing";
    };

    View.prototype.mouseMove = function(ev) {
        var d = this.dragging;
        if (!d)
            return;
        var dx = ev.clientX-d.startX;
        if (Math.abs(dx) > 3 || Math.abs(ev.clientY-d.startY) > 3)
            d.moved = true;
        if (d.ruler) {
            this.rulerSel.x2 = Math.max(0, Math.min(this.dataW, d.x0+dx));
            this.draw();
            return;
        }
        if (!d.moved)
            return;
        var l = d.locus;
        var shift = -dx/this.dataW*(l.end-l.start);
        this.goTo(l.chr, l.start+shift, l.end+shift);
    };

    View.prototype.mouseUp = function(ev) {
        var d = this.dragging;
        if (!d)
            return;
        this.dragging = null;
        this.canvas.style.cursor = "grab";
        if (d.ruler) {
            var s = this.rulerSel;
            this.rulerSel = null;
            if (Math.abs(s.x2-s.x1) > 3) {
                var a = this.bpAt(Math.min(s.x1, s.x2)), b = this.bpAt(Math.max(s.x1, s.x2));
                this.goTo(this.locus.chr, a, b);
            } else
                this.draw();
            return;
        }
        if (d.moved)
            this.load();
        else
            this.click(d.ev);
    };

    View.prototype.wheel = function(ev) {
        /* ctrl+wheel (also a pinch on a touchpad) zooms, a sideways scroll pans. The normal wheel scrolls the
         * tracks up and down. */
        var x = this.dataX(ev);
        if (x===null)
            return;
        var l = this.locus;
        this.inWheel = true;
        if (ev.ctrlKey || ev.metaKey) {
            ev.preventDefault();
            this.zoom(Math.exp(ev.deltaY*0.01), this.bpAt(x));
        } else if (Math.abs(ev.deltaX) > Math.abs(ev.deltaY)) {
            ev.preventDefault();
            var shift = ev.deltaX/this.dataW*(l.end-l.start);
            this.goTo(l.chr, l.start+shift, l.end+shift);
        }
        this.inWheel = false;
    };

    View.prototype.throttleLoad = function() {
        /* while dragging or wheeling: read new data at most every 200 ms, the region read is a screen wider on each side */
        var self = this;
        if (self.throttleTimer)
            return;
        self.throttleTimer = setTimeout(function() {
            self.throttleTimer = null;
            self.load();
        }, 200);
    };

    View.prototype.trackAt = function(y) {
        for (var t of this.tracks)
            if (y >= t.y && y < t.y+t.h)
                return t;
        return null;
    };

    View.prototype.hitTest = function(t, x, y) {
        /* {pos, chrom, features, value} under the mouse in track t */
        var bpp = (this.locus.end-this.locus.start)/this.dataW;
        var pos = this.bpAt(x);
        var hit = {chrom: this.locus.chr, pos: pos, features: [], value: null};
        if (!t.items)
            return hit;
        if (t.conf.type==="wig" || this.isDensity(t)) {
            var px = Math.floor(x);
            if (t.pix && px >= 0 && px < t.pix.length && !isNaN(t.pix[px]))
                hit.value = t.pix[px];
            return hit;
        }
        if (t.conf.type==="interact") {
            hit.features = this.interactHits(t, x, y-t.y);
            return hit;
        }
        var cand = t.items;
        if (t.rows) {
            var ri = Math.floor((y-t.y-2)/t.rowH);
            cand = t.rows[ri] || [];
        }
        var slack = 2*bpp;
        if (t.conf.type==="barchart") {
            // the chart or the gene under the mouse, and the bar
            hit.features = cand.filter(function(f) {
                var ch = f._chart;
                return (ch && x >= ch.x0 && x < ch.x0+ch.bw*ch.n) || (f.start-slack <= pos && f.end+slack >= pos);
            });
            var fb = hit.features[0];
            if (fb && fb._chart && x >= fb._chart.x0 && x < fb._chart.x0+fb._chart.bw*fb._chart.n)
                hit.bar = Math.floor((x-fb._chart.x0)/fb._chart.bw);
            return hit;
        }
        hit.features = cand.filter(function(f) { return f.start-slack <= pos && f.end+slack >= pos; });
        return hit;
    };

    View.prototype.click = function(ev) {
        var rect = this.canvas.getBoundingClientRect();
        var x = ev.clientX-rect.left-cLabelW, y = ev.clientY-rect.top;
        var t = this.trackAt(y);
        if (!t || x < 0) {
            this.hidePopup();
            return;
        }
        var hit = this.hitTest(t, x, y);
        hit.label = hit.features.length!==0 ? this.featLabel(t, hit.features[0]) : null;
        if (this.opts.onClick && this.opts.onClick(t.conf, hit, ev)) {
            this.hidePopup();
            return;
        }
        this.showPopup(t, hit, ev);
    };

    View.prototype.showPopup = function(t, hit, ev) {
        /* details of the features or the value under the mouse */
        var h = [];
        var fields = t.hdr && t.hdr.fields;
        if (hit.value!==null)
            h.push("<b>"+esc(t.conf.name)+"</b><br>"+esc(hit.chrom)+":"+prettyNum(hit.pos+1)+"<br>Value: "+
                esc(+hit.value.toPrecision(4))+(this.isDensity(t) ? " (items in this region)" : ""));
        for (var f of hit.features.slice(0, 5)) {
            if (h.length!==0)
                h.push("<hr style='margin:4px 0'>");
            var label = this.featLabel(t, f);
            h.push("<b>"+esc(label || t.conf.name)+"</b>");
            h.push("<br>"+esc(f.chrom)+":"+prettyNum(f.start+1)+"-"+prettyNum(f.end)+
                (f.strand==="+" || f.strand==="-" ? " ("+f.strand+")" : ""));
            if (t.conf.type==="barchart")
                h.push(this.barChartPopup(t, f, f===hit.features[0] ? hit.bar : undefined));
            if (f.fields && fields) {
                for (var i=3; i<f.fields.length && i<fields.length; i++) {
                    var nm = fields[i];
                    if (/^(chromStarts|blockSizes|exonFrames|blockCount|thickStart|thickEnd|reserved|itemRgb|chromStart|chromEnd|strand|expCount|expScores|color|_.*)$/.test(nm))
                        continue;
                    var val = f.fields[i];
                    if (val==="" || val===".")
                        continue;
                    if (val.length > 200)
                        val = val.slice(0, 200)+"...";
                    h.push("<br><span style='color:#777'>"+esc(nm)+":</span> "+esc(val));
                }
            }
        }
        if (h.length===0) {
            this.hidePopup();
            return;
        }
        this.placePopup(h.join(""), ev);
    };

    View.prototype.placePopup = function(html, ev) {
        /* show the popup with this html next to the mouse */
        this.tip.style.display = "none";
        var p = this.popup;
        p.innerHTML = html;
        p.style.display = "block";
        var box = this.el.getBoundingClientRect();
        var left = Math.min(ev.clientX-box.left+8, box.width-p.offsetWidth-4);
        var top = ev.clientY-box.top+8;
        if (top+p.offsetHeight > box.height)
            top = Math.max(0, ev.clientY-box.top-p.offsetHeight-8);
        p.style.left = Math.max(0, left)+"px";
        p.style.top = top+"px";
    };

    View.prototype.hidePopup = function() {
        this.popup.style.display = "none";
    };

    View.prototype.hoverInteract = function(y, x) {
        /* the links under the mouse are emphasized. y null: the mouse left. */
        var t = (y===null || this.dragging) ? null : this.trackAt(y);
        var hits = (t && t.conf.type==="interact" && t.items) ? this.interactHits(t, x, y-t.y) : [];
        for (var tr of this.tracks) {
            var cur = tr===t ? hits : [];
            var old = tr.hoverItems || [];
            if (old.length!==cur.length || old.some(function(f, i) { return f!==cur[i]; })) {
                tr.hoverItems = cur;
                this.draw();
            }
        }
    };

    View.prototype.hoverBar = function(ev, y, x) {
        /* over a bar of a bar chart: its value next to the mouse, and the bar outlined. y null: not over the data. */
        var t = (y===null || this.dragging) ? null : this.trackAt(y);
        var cur = null;
        if (t && t.conf.type==="barchart" && t.items && !this.isDensity(t)) {
            var hit = this.hitTest(t, x, y);
            var f = hit.features[0];
            // only over the chart itself, not the gene line and name under it
            var ri = t.rows ? Math.floor((y-t.y-2)/t.rowH) : 0;
            var yIn = y-t.y-2-ri*t.rowH;
            if (f && hit.bar!==undefined && yIn >= 0 && yIn <= cBarH)
                cur = {f: f, i: hit.bar};
        }
        for (var tr of this.tracks) {
            var want = tr===t ? cur : null;
            var old = tr.hoverBar || null;
            if ((old && old.f)!==(want && want.f) || (old && old.i)!==(want && want.i)) {
                tr.hoverBar = want;
                this.draw();
            }
        }
        var tip = this.tip;
        if (!cur) {
            tip.style.display = "none";
            return;
        }
        var c = t.conf, vals = this.barValues(t, cur.f);
        var unit = (c.metric ? c.metric+" " : "")+(c.unit || "");
        tip.innerHTML = "<span style='display:inline-block; width:9px; height:9px; margin-right:4px; background:"+
            esc(c.barColors && c.barColors[cur.i] || "#888")+"'></span><b>"+esc((c.bars || [])[cur.i] || "bar "+(cur.i+1))+
            "</b>: "+esc(+(vals[cur.i] || 0).toPrecision(4))+" "+esc(unit)+
            " <span style='color:#777'>"+esc(this.featLabel(t, cur.f))+"</span>";
        tip.style.display = "block";
        var box = this.el.getBoundingClientRect();
        tip.style.left = Math.max(0, Math.min(ev.clientX-box.left+12, box.width-tip.offsetWidth-4))+"px";
        tip.style.top = Math.max(0, ev.clientY-box.top-tip.offsetHeight-6)+"px";
    };

    View.prototype.hover = function(ev) {
        var rect = this.canvas.getBoundingClientRect();
        var x = ev.clientX-rect.left;
        if (x < cLabelW) {
            this.guide.style.display = "none";
            this.hoverInteract(null);
            this.hoverBar(ev, null);
            var t = this.trackAt(ev.clientY-rect.top);
            var menu = t && (t.conf.type==="wig" || t.conf.type==="barchart");
            this.canvas.title = t ? (t.conf.name || "")+(menu ? " - click to change the "+(t.conf.type==="wig" ? "display or the " : "")+"scale" : "") : "";
            this.canvas.style.cursor = menu ? "pointer" : "grab";
            return;
        }
        this.canvas.title = "";
        if (!this.dragging)
            this.canvas.style.cursor = "grab";
        this.hoverInteract(ev.clientY-rect.top, x-cLabelW);
        this.hoverBar(ev, ev.clientY-rect.top, x-cLabelW);
        var box = this.el.getBoundingClientRect();
        this.guide.style.left = (ev.clientX-box.left)+"px";
        this.guide.style.display = "block";
    };

    return {
        create: function(div, opts) { return new View(div, opts); },
        parseLocus: parseLocus
    };
})();
