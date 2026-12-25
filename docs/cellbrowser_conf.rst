Configuring cellbrowser.conf
----------------------------

The file ``cellbrowser.conf`` is the main configuration file for a Cell Browser dataset.
It is a Python-format key-value file that tells ``cbBuild`` where to find your data files
and how to display them in the browser.

A sample file can be created with the command ``cbBuild --init`` or be copied from
`our Github repo <https://github.com/ucscGenomeBrowser/cellBrowser/blob/develop/src/cbPyLib/cellbrowser/sampleConfig/cellbrowser.conf>`_.
For the companion file that describes dataset metadata (title, abstract, methods, etc.),
see :doc:`dataDesc`.

.. contents:: Settings on this page
   :local:
   :depth: 1

Required Settings
~~~~~~~~~~~~~~~~~

These settings must be present in every ``cellbrowser.conf``.

``name``
   Internal short name for the dataset. This becomes the output directory name and appears
   in the URL. Use only lowercase letters, numbers, and hyphens — no special characters or
   whitespace. If you use dataset hierarchies/collections, this tag is ignored in favor of
   the directory structure.

   ::

      name = "my-dataset"

``shortLabel``
   Human-readable name of the dataset, shown in the dataset list and at the top of the
   browser view.

   ::

      shortLabel = "My Single-Cell Dataset"

``exprMatrix``
   Path to the expression matrix file. Genes should be rows and cells should be columns.
   Can be a tab-separated ``.tsv.gz`` file or in Matrix Market format (``.mtx.gz``, with
   accompanying ``.features.tsv.gz`` and ``.barcodes.tsv.gz`` files sharing the same base name).

   ::

      exprMatrix = "exprMatrix.tsv.gz"

``meta``
   Path to the cell annotation metadata table. One row per cell, tab- or comma-separated.
   The first column must contain cell identifiers matching those in the expression matrix.
   There should be at least two columns: the cell name and a cluster assignment. The file
   must include a header line. To speed up processing, the cells in this file should be in
   the same order as in the expression matrix.

   ::

      meta = "meta.tsv"

``coords``
   A list of coordinate files for dimensionality reduction layouts (e.g. t-SNE, UMAP).
   Each entry is a dictionary with at least ``file`` and ``shortLabel``. The coordinate
   files are three-column tab-separated files in the format ``cellName, x, y``. Cell names
   must match the expression matrix. The number of rows does not need to match the expression
   matrix, allowing you to specify a subset of cells.

   Each coordinate entry supports these keys:

   - ``file``: (required) path to the coordinate TSV file
   - ``shortLabel``: (required) human-readable label shown in the layout dropdown
   - ``flipY``: set to ``True`` if y-coordinates need to be flipped (common with R/Matplotlib output). Default: ``False``
   - ``colorOnMeta``: a metadata field name to automatically color on when this layout is activated
   - ``showLabels``: set to ``False`` to hide the cluster labels on this layout only, e.g. on a spatial slide where the labels of cell types spread over the whole slide would pile up in the middle. Overrides the dataset-wide ``showLabels``. Default: the dataset-wide setting
   - ``lineFile``: path to a TSV file with columns ``x1, x2, y1, y2`` to overlay lines (e.g. trajectory trees) on top of cells
   - ``lineFlipY``: set to ``True`` to flip the y-axis of the lines relative to the points. Default: ``False``
   - ``annots``: a list of ``[x, y, "text"]`` entries to manually add text annotations at specific positions
   - ``outlines``: path to a file with cell outlines (segmentation polygons) for a spatial layout, in the
     same coordinate system as the layout's ``file``. When the user zooms in far enough, the outlines are
     drawn, filled with the cell colors, instead of the dots. View > Hide cell outlines switches them off.
     Supported files:

     - a table with one row per point and the columns cell ID, x, y, with a header line, ``.csv`` or
       ``.tsv``, optionally gzipped. The points of a cell must be on consecutive rows, in drawing order.
       Xenium's ``cell_boundaries.csv.gz`` is in this format.
     - Xenium's ``cell_boundaries.parquet``
     - Vizgen MERSCOPE cell boundaries in parquet format (columns ``EntityID`` and ``Geometry``), e.g.
       ``cell_boundaries.parquet`` or ``cellpose_micron_space.parquet``. Of the z-planes, the middle one is
       used. The older per-FOV HDF5 files can be converted with ``vpt convert-geometry``.

     Parquet files need the Python package ``pyarrow``.

     With 100,000 or more cells, the outlines are written as tiles, so the browser loads only the part
     of the tissue that is in view.
   - ``outlineTiles``: set to ``True`` or ``False`` to write the outlines as tiles or as one file,
     whatever the number of cells. Default: tiles from 100,000 cells

   ::

      coords = [
          {
              "file": "tsne.coords.tsv",
              "shortLabel": "t-SNE",
              "flipY": False
          },
          {
              "file": "umap.coords.tsv",
              "shortLabel": "UMAP"
          }
      ]

``clusterField``
   The name of the field in the metadata table that contains cluster assignments. This
   field is used as the default grouping for marker genes and other cluster-level features.

   ::

      clusterField = "WGCNAcluster"

``labelField``
   The name of the field in the metadata table whose values are displayed as cluster labels
   on the scatter plot. Often the same as ``clusterField``.

   ::

      labelField = "WGCNAcluster"

``sampleField``
   Optional. The field with the unit of biological replication: donor, patient, animal, organoid
   line. It is not the sequencing library: for hashtag- or genotype-multiplexed pools, use the
   demultiplexed donor field, not the pool ID. The proportion plot (Tools > Proportion plot)
   preselects it as the replicate and uses it to compute p-values. Without it, the proportion plot
   guesses a field from its name (donor, sample, patient, ...). cbBuild stops with an error if the
   field does not exist or is not categorical.

   ::

      sampleField = "donor"

``geneIdType``
   Specifies how gene identifiers in the expression matrix should be interpreted. Accepted
   values:

   - ``"auto"``: automatically detects Ensembl human/mouse IDs and translates them to gene symbols
   - ``"gencode-human"``: GENCODE/Ensembl human gene IDs
   - ``"gencode-mouse"``: GENCODE/Ensembl mouse gene IDs
   - ``"symbol"``: gene symbols (optionally specify a database for symbol validation or genome mapping with cbHub)
   - ``"raw"``: disables symbol checking entirely; use this for non-human/mouse Ensembl IDs when symbols are already provided in the matrix (pipe-separated in TSV format or tab-separated in MTX format)

   ::

      geneIdType = "auto"


Optional Settings
~~~~~~~~~~~~~~~~~

Dataset Filters and Ordering
^^^^^^^^^^^^^^^^^^^^^^^^^^^^^

These settings control how the dataset appears in the dataset browser list and are most
useful when hosting multiple datasets on a single Cell Browser instance (e.g. cells.ucsc.edu).

``priority``
   A number that determines the order of datasets in the list. Smaller values appear first.

   ::

      priority = 10

``tags``
   A list of tags shown in the dataset browser, useful for categorizing datasets by technology.

   ::

      tags = ["smartseq2"]

``body_parts``
   Organ or body part labels used for dataset filtering. Only displayed as filter options if
   at least one dataset in the instance has this set. Can be a list.

   ::

      body_parts = ["brain", "cortex"]

``organisms``
   Organism labels for dataset filtering. Can be a list.

   ::

      organisms = ["Human (H. sapiens)"]

``diseases``
   Disease labels for dataset filtering. Can be a list.

   ::

      diseases = ["Healthy"]

``projects``
   Project labels for dataset filtering. Can be a list.

   ::

      projects = ["Human Cell Atlas"]

``life_stages``
   Life stage labels for dataset filtering. Can be a list.

   ::

      life_stages = ["embryo"]

``domains``
   Research domain labels for dataset filtering. Can be a list.

   ::

      domains = ["Neuroscience"]

``sources``
   Data source or repository labels (e.g. where the data was obtained from). Can be a list.

   ::

      sources = ["GEO"]

``visibility``
   Set to ``"hide"`` to exclude this dataset from the dataset list. Useful for
   pre-publication data that should not yet be publicly visible.

   ::

      visibility = "hide"

``links``
   Only for collections. Also show datasets that live elsewhere in the tree, without a
   second copy on disk. Each entry is a dataset's name, which is its path relative to
   the top-level collection. You can link a single dataset or a whole collection.

   ::

      links = ["sea-ad-mtg/cohort"]

   Use a dictionary instead of a string to relabel the dataset or to place it somewhere
   specific in the list. Any setting in the dictionary overrides the linked dataset's own
   value, and ``priority`` sorts it together with the collection's real subdirectories.

   ::

      links = [
          {"name" : "sea-ad-mtg/cohort", "shortLabel" : "Middle temporal gyrus", "priority" : 5},
      ]

   A link target has to be built before the collection that links to it, since the link is
   resolved by reading the target's ``dataset.json``. A linked dataset still belongs to its
   own collection, so its "Collection" dropdown leads back there and not to the collection
   it was linked from. See :doc:`collections` for the full description.


Gene and Expression Settings
^^^^^^^^^^^^^^^^^^^^^^^^^^^^^

``quickGenesFile``
   Path to a CSV file of genes to highlight in the "quick genes" table on the left sidebar.
   This is optional but highly recommended — even 2–3 quick genes makes the browser
   significantly more intuitive for users.

   ::

      quickGenesFile = "quickGenes.csv"

``geneSets``
   Optional. A file of named gene sets, listed under "Gene sets" in the Genes tab. Clicking a set
   colors the cells by its score: each gene is scaled to mean 0 and standard deviation 1 over all
   cells, and the score is the mean of these, so a highly expressed gene does not outweigh the
   others. Useful for curated lists that go with the paper, e.g. genes up in severe disease, or
   druggable genes. A ``.gmt`` file has one set per line: the name, a description, then the
   genes, all tab-separated. Any other file has two columns, set name and gene, one gene per
   line, tab- or comma-separated. Genes can be symbols or IDs; those not in the matrix are skipped
   with a message. Only shown on sites with ``showGeneSets=on`` in ``cb.conf``.

   ::

      geneSets = "geneSets.gmt"

``markers``
   A list of marker gene files. Each entry is a dictionary with ``file`` and ``shortLabel``.
   Marker files are tab-separated with columns for cluster name, gene symbol, p-value, and
   enrichment, plus any additional columns you want to display. You can provide multiple
   marker files (e.g. from different algorithms or differential expression analyses).

   Each entry supports these additional keys:

   - ``sortColumn``: column index (as a number) to sort by, instead of the first column
   - ``sortOrder``: ``"asc"`` (default) or ``"desc"``
   - ``columnOrder``: a list of column header names controlling the left-to-right
     order of the columns in the marker pop-up. The gene/ID column is always shown
     first; any columns you list follow in that order, and any remaining columns are
     appended after them.
   - ``columnLabels``: a dictionary mapping original column header names to the
     labels to display instead, e.g. to give a terse column a friendlier heading.

   ::

      markers = [
          {"file": "markers.tsv", "shortLabel": "Cluster-specific markers",
           "columnOrder": ["symbol", "avg_diff", "p_val"],
           "columnLabels": {"avg_diff": "avg diff", "p_val": "P-value"}}
      ]

``unit``
   A string describing the unit of values in the expression matrix. Shown on the genome
   browser and on the violin plot y-axis.

   ::

      unit = "TPM"

   Common values: ``"read count/UMI"``, ``"log of read count/UMI"``, ``"TPM"``,
   ``"log of TPM"``, ``"CPM"``, ``"FPKM"``, ``"RPKM"``

``matrixType``
   Format of the numbers in the expression matrix. In most cases ``"auto"`` works correctly.

   - ``"auto"``: auto-detect the number format (default)
   - ``"int"``: integers
   - ``"float"``: floating point numbers
   - ``"forceInt"``: force interpretation as integers when values are expressed in formats like ``3.123e10`` or ``100.000``

   ::

      matrixType = "auto"

``geneLabel``
   If your expression matrix contains something other than genes (e.g. lipids, peaks, or
   plankton), this setting replaces the word "gene" throughout the user interface.

   ::

      geneLabel = "Peak"

``atacSearch``
   For ATAC-seq datasets, specifies the gene model version to use for searching peaks
   around genes. The value should combine the UCSC assembly name with the gene model version.
   See :doc:`howto` for details on setting up ATAC-seq data.

   ::

      atacSearch = "hg38.gencode-34"


Metadata Display Settings
^^^^^^^^^^^^^^^^^^^^^^^^^^^

``enumFields``
   A list of metadata field names that should be treated as categorical (enumerated) values
   rather than being auto-detected as numeric and binned. Useful when a field like cluster ID
   or chip ID contains numbers but should be displayed as discrete categories.

   ::

      enumFields = ["c1_cell_id"]

``enumOrder``
   A dictionary mapping metadata field names to text files that specify a custom sort order
   for the values. Each text file should contain one value per line in the desired display order.

   ::

      enumOrder = {"WGCNAcluster": "clusterorder.txt"}

``metaDesc``
   Path to a two-column TSV or CSV file with longer descriptions for metadata fields. When
   present, a small info icon appears next to the field name and the description is shown
   on mouse-over.

   ::

      metaDesc = "metaDesc.tsv"

``metaOpt``
   A dictionary of display options for specific metadata fields. Currently supports ``fontSize``
   to reduce the font size for fields with very long value names.

   ::

      metaOpt = {"Cluster_field": {"fontSize": "10px"}}

``skipFields``
   A list of metadata field names to drop when building the dataset. Listed fields
   are removed from the cell metadata and will not appear in the **Annotation** tab
   or the coloring options. Use this to exclude columns from your input metadata that
   are not useful for browsing (e.g. internal IDs or intermediate QC columns) without
   having to edit the input file.

   ::

      skipFields = ["orig.ident", "internal_qc_flag"]

``defColorField``
   The metadata field to use for coloring when the cell browser first opens. If set to
   ``"None"`` (the string, not Python's ``None``), no coloring is applied on startup.

   ::

      defColorField = "Pseudotime"

``acronymFile``
   Path to a two-column TSV or CSV file mapping short cluster names (as used in ``meta.tsv``)
   to longer, human-readable labels. The long labels are shown on mouse-over or when clicking
   a cluster name. Useful when metadata uses acronyms.

   ::

      acronymFile = "acronyms.tsv"


Visual Display Settings
^^^^^^^^^^^^^^^^^^^^^^^^

``showLabels``
   Whether cluster labels are shown on the scatter plot by default. Default: ``True``.
   To turn labels off for only one layout, use ``showLabels`` inside that layout's entry in ``coords``.

   ::

      showLabels = True

``radius``
   The radius of the cell circles on the scatter plot. If not specified, a reasonable
   default is calculated based on dataset size.

   ::

      radius = 5

``alpha``
   The transparency of the cell circles. If not specified, a reasonable default is used.
   Values range from 0 (fully transparent) to 1 (fully opaque).

   ::

      alpha = 0.3

``binStrategy``
   Controls how expression values are assigned to color bins. Default: ``"cells"``.

   - ``"cells"``: create bins where each bin contains a similar number of cells (but with potentially very different expression ranges)
   - ``"range"``: create bins that each span a similar expression range (but with potentially very different cell counts)

   ::

      binStrategy = "range"

``defQuantPal``
   Default color palette for quantitative (numeric) data such as gene expression.
   See `palette.js <http://google.github.io/palette.js/>`_ for available palettes,
   or change the palette in the UI and look at the URL to find the value.

   ::

      defQuantPal = "viridis"

``defCatPal``
   Default color palette for categorical data (e.g. cluster names).

   ::

      defCatPal = "rainbow"

``colors``
   Custom color assignments for metadata values. A dictionary mapping metadata field names
   to TSV or CSV files. Each color file has two columns (no header line): the metadata value
   and a color (as a six-digit hex code with or without ``#``, or a CSS/R color name). The
   special field name ``"__default__"`` applies colors across all fields.

   For backwards compatibility, a single filename string (instead of a dictionary) is also
   accepted and behaves the same as ``"__default__"``.

   Currently only ``cbImportScanpy`` generates these files automatically, as Seurat does
   not yet have a standard for storing colors.

   ::

      colors = {
          "cluster": "cluster_colors.tsv",
          "__default__": "allcolors.tsv"
      }

``clusterPngDir``
   Path to a directory of PNG images for clusters. When set, small images are shown in
   the tooltip when hovering over cluster labels.

   ::

      clusterPngDir = "clusterImgs"


Line Overlay Settings
^^^^^^^^^^^^^^^^^^^^^^

These settings adjust the appearance of trajectory or tree lines when using the ``lineFile``
option in a coordinate entry.

``lineColor``
   Color of the overlay lines, as a hex code. Default: dark grey.

   ::

      lineColor = "#112233"

``lineAlpha``
   Transparency of the overlay lines. Default: ``0.5``.

   ::

      lineAlpha = 0.3

``lineWidth``
   Width of the overlay lines in pixels. Default: ``3``.

   ::

      lineWidth = 5


Genome Browser Integration
^^^^^^^^^^^^^^^^^^^^^^^^^^^^

``hubUrl``
   URL to a UCSC track hub with BAM file reads and expression values, or a full link
   to a UCSC Genome Browser session. When set, "genome" links appear next to gene symbols
   in the marker gene pop-up and clicking them opens the Genome Browser centered on
   that gene. The dataset information page shows the line "Genome browser tracks: Open on
   UCSC Genome Browser | Open in IGV", and the toolbar gets the buttons "Genome Browser"
   and "IGV". "Open in IGV" reads the hub.txt, collects the bigWig, bigBed, BAM and VCF
   files of the ``ucscDb`` assembly and sends them to IGV Desktop on the user's
   computer, which must be running (it listens on port 60151). If IGV cannot be reached,
   a dialog explains how to start it and lists the file URLs for loading by hand.

   The hub.txt path can be relative to the dataset directory, e.g. ``hub/hub.txt`` or,
   in a dataset of a collection, ``../hub/hub.txt``. It is always given to the Genome
   Browser as a full URL on the server that serves the dataset. Use this instead of a
   hand-written Genome Browser link in ``other_url`` of ``desc.conf``.

   For a relative path, ``cbBuild`` checks the hub: it stops with an error if the hub.txt
   exists neither in the input nor in the output directory. It reads the hub.txt,
   genomes.txt, trackDb files and includes, and copies the hub.txt and every file they
   refer to (bigDataUrl and its .bai/.tbi index, html, description pages, ...) into the
   output directory, at the same relative path, when the file is missing there or older
   than the input file. Other files in the hub directory are not copied. A hub directory
   in the output that is a symlink to the input directory is left alone. A value without
   a slash is the name of a native track on genome.ucsc.edu (e.g. ``tabulaMuris``) and is
   not checked. Several hubs and native tracks can be given, separated by commas, the
   Genome Browser link then opens all of them, and "Open in IGV" and the genome tracks
   panel use the tracks of all the hubs.

   ::

      hubUrl = "hub/hub.txt"
      hubUrl = "http://cells.ucsc.edu/cortex-dev/hub/hub.txt"
      hubUrl = "gtexGeneV8,gtexCov"
      hubUrl = "hub/hub.txt,https://example.org/otherHub/hub.txt"

``igvHubUrl``
   A track hub for the genome tracks panel under the plot (``showIgv`` in ``cb.conf``)
   only, for a dataset whose ``hubUrl`` is not a hub.txt but native tracks or a session
   link. Paths and lists work like ``hubUrl`` and ``cbBuild`` checks and copies the hubs
   the same way. The panel shows its bigWig and bigBed tracks; ``bigDataUrl`` can be a full URL,
   e.g. a file under https://hgdownload.soe.ucsc.edu/gbdb/.

   ::

      igvHubUrl = "igvHub/hub.txt"

``ucscDb``
   UCSC assembly name of the track hub files, e.g. ``hg38``, ``hg19``, ``mm10``.
   Required with ``hubUrl``.

   ::

      ucscDb = "hg38"


Split-Screen Startup
^^^^^^^^^^^^^^^^^^^^^

``split``
   Start the browser in split-screen mode. The value is a dictionary that can specify
   a second coordinate set, a metadata field, or a gene for the second pane.

   ::

      # Show a different layout on the second pane, colored by a metadata field
      split = {"coords": "umap", "meta": "spatial"}

      # Color the second pane by a gene
      split = {"gene": "HOXA2"}
