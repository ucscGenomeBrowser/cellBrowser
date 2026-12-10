With Cell Ranger
================

Find the ``cellranger`` **OUT** directory, it should contain an ``analysis`` directory and
a subdirectory ``filtered_gene_bc_matrices``. The **OUT**
directory will be the input for our tool ``cbImportCellranger``. The tool converts the
``cellranger`` files to ones formatted for ``cbBuild``.

As we are reading Cell Ranger ``mtx`` files, we need the scipy package (add ``--user``
if you are not the admin on your machine)::

    pip install scipy

The example below use the pbmc3k ``cellranger`` output files from the 10x website.
First, download the files with the command::

    rsync -Lavzp genome-test.gi.ucsc.edu::cells/datasets/pbmc3kCellranger/ ./pbmc3kCellranger/ --progress

Next, run ``cbImportCellranger`` to convert the ``cellranger`` files into something
that can be used to build a cell browser::

        cbImportCellranger -i pbmc3kCellranger -o cellrangerOut --name pbmc3k_cellranger

The ``-i`` option specifies the input ``cellranger`` directory and the ``-o`` option
specifies a name for the output directory. You can use the ``-n`` option to change the
dataset name in the cell browser; if it is not specified, it will default to the output
directory name.

Lastly, go into the ``cellrangerOut`` directory and run ``cbBuild`` to create a cell browser::
    
    cd cellrangerOut
    cbBuild -o ~/public_html/cells -p 9999

Convert a Loupe Browser ``.cloupe`` file
^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^

Cell Ranger also writes a ``cloupe.cloupe`` file for the 10x Loupe Browser. If you
have annotated your cells in Loupe Browser, for example by creating a category with
cell type names, the ``.cloupe`` file is the easiest way to get these annotations into
a cell browser. ``cbImportScanpy`` reads ``.cloupe`` files directly, no 10x software is
needed. It requires Python3 with Scanpy, see :doc:`scanpy`::

    cbImportScanpy -i myAnalysis.cloupe -o loupeOut -n my-dataset
    cd loupeOut
    cbBuild -o ~/public_html/cells -p 9999

These parts of the ``.cloupe`` file are exported:

* the expression matrix, only the "Gene Expression" features. For Multiome (ATAC + GEX)
  files, the peaks and motifs are not exported.
* all projections (t-SNE, UMAP, also the ATAC ones), as layouts
* all clusterings, as cell annotation fields: the ones made by Cell Ranger, like
  "Graph-based" and "K-means (K=2)", and the categories that you made in Loupe Browser.
  Cells that are not assigned to a group in a category get the value "unassigned".

The default annotation field, used for coloring, labels and marker genes, is the last
category that was made in Loupe Browser. If there is none, it is Cell Ranger's
graph-based clustering. Use ``--clusterField`` to choose another one. The marker genes
are calculated with Scanpy. The ``.cloupe`` file is copied to the output directory and
can be downloaded from the cell browser.

Note that a ``.cloupe`` file that was never edited in Loupe Browser has only Cell Ranger's
clusters, named "Cluster 1", "Cluster 2", etc., and no cell type names.
