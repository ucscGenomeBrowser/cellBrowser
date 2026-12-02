How To...
_________

How to determine the correct gene model version
^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^

If you don't know the GENCODE version used, cbGenes can determine the most likely version:

::

 cbGenes guess exprMatrix.tsv.gz human

The first column of this file should be gene symbols of GENCODE gene IDs.

How to create a cell browser using a Seurat RDS file
^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^

You can go from an RDS file to cell browser for a dataset in three easy steps:

Step 1: Export an RDS file of your Seurat object
""""""""""""""""""""""""""""""""""""""""""""""""

From within R, run this command to create an RDS file fo your dataset::

  saveRDS(objName, "myDataset.rds")

Step 2: Use cbImportSeurat to export 
""""""""""""""""""""""""""""""""""""

Next, you will use cbImportSeurat to create the files needed for a cell browser using the data in the RDS file::

  cbImportSeurat -i myDataset.rds -o myRdsImport -n seurat-import

Note: cbImportSeurat will work with RDS files from Seurat v2 or v3. When importing data, you need to have installed the same version of Seurat that was used to create the RDS file.

Step 3: Build a Cell Browser
""""""""""""""""""""""""""""

Lastly, go into the output directory specified in the cbImportSeurat command and run cbBuild to create the cell browser::

  cd myRdsImport
  cbBuild -o ~/public_html/cb

Or, if you don't have a webserver already, use the built-in one:

  cbBuild -o /myHtmlFiles -p 8888

You should now be able to access your cell browser from the web.

How to use the cell browser export function in Seurat3
^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^

It is a simple, single-line command to build a web-accessible cell browser from a Seurat object from within R:: 

 ExportToCellbrowser(myObj, dir="myDatasetExport", cb.dir="htdocs", dataset.name="pbmcSmall", port=8080)




How to run a basic Seurat pipeline using cbSeurat
^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^

Going from an expression matrix to a cell browser by running our basic Seurat pipeline takes two steps:

Step 1: Run cbSeurat on your expression matrix
""""""""""""""""""""""""""""""""""""""""""""""

First, run a Seurat pipeline on your expression matrix using ``cbSeurat``::

  cbSeurat --exprMatrix=myExpressionMatrix.tsv.gz --name=myDataset --outDir=seurat-out

Step 2: Build a Cell Browser
""""""""""""""""""""""""""""

Next, go into the output directory specified in the cbImportSeurat command and run cbBuild to create the cell browser::

  cd seurat-out
  cbBuild -o ~/public_html/cb

Or, if you don't have a webserver already, start the built-in one:

  cbBuild -o /myHtmlFiles -p 8888


How to configue a basic cbSeurat pipeline
^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^

Running ``cbSeurat`` will run a basic Seurat pipeline with the default settings. ``cbSeurat`` can be configured through a `seurat.conf <https://github.com/maximilianh/cellBrowser/blob/master/src/cbPyLib/cellbrowser/sampleConfig/seurat.conf>`_.

Step 1: Copy a seurat.conf 
""""""""""""""""""""""""""

cbSeurat can be used to copy down an example seurat.conf::
 
  cbSeurat --init

Step 2: Edit your seurat.conf
"""""""""""""""""""""""""""""

Now that you have a seurat.conf in your current directory, open it up and edit it! If this file is in the same 
directory where you are running ``cbSeurat``, it will be automatically picked up. 



How to create a cell browser using a Scanpy h5ad file
^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^

Going from an h5ad file to cell browser for a dataset takes two steps:

Step 1: Use cbImportScanpy to export 
""""""""""""""""""""""""""""""""""""

First, you will use cbImportScanpy to create the files needed for a cell browser using the data in the RDS file::

  cbImportScanpy -i myDataset.h5ad -o scanpy-import -n my-dataset

Step 2: Build a Cell Browser
""""""""""""""""""""""""""""

Then, go into the output directory specified in the cbImportSeurat command and run cbBuild to create the cell browser::

  cd scanpy-import
  cbBuild -o ~/public_html/cb

Or, if you don't have a webserver already, start the built-in one:

  cbBuild -o /myHtmlFiles -p 8888

You should now be able to access your cell browser from the web or your local computer.


How to create a cell browser from a 10x Loupe Browser .cloupe file
^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^

``cbImportScanpy`` can read ``.cloupe`` files, the format of the 10x Loupe Browser. This
exports the gene expression matrix, the t-SNE and UMAP projections and all clusterings,
including the cell categories that you made in Loupe Browser::

  cbImportScanpy -i myAnalysis.cloupe -o loupe-import -n my-dataset
  cd loupe-import
  cbBuild -o ~/public_html/cb

The last category made in Loupe Browser is the default annotation. For Multiome files,
only the gene expression features are exported. See :doc:`cellranger` for more details.


How to convert a Scanpy object within Python
^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^

It a few simple commands to build a ``cellbrowser.conf`` and all the files you need for a cell
browser. This is particularly useful for Jupyter notebooks. 


Step 1: Export the data needed
""""""""""""""""""""""""""""""

Load the cell browser package and export the files from the scanpy object::

 import cellbrowser.cellbrowser as cb
 cb.scanpyToCellbrowser(adata, "scanpyOut", "myScanpyDataset")

Step 2: Build the cell browser
""""""""""""""""""""""""""""""

Next, build the dataset::

  cb.build("scanpyOut", "~/public_html/cb")

Step 3: Start (and stop) web server (optional)
""""""""""""""""""""""""""""""""""""""""""""""

This step is only necessary if you don't already have a web server running that is servering up the output of step 2.

Start the web server::

  cb.serve("~/public_html/cb", 8888)

Stop the webserver when you're done::

  cb.stop()


How to run a basic Scanpy pipeline using cbScanpy
^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^

Going from an expression matrix to a cell browser by running our basic Scanpy pipeline takes two steps:

Step 1: Run cbScanpy on your expression matrix
""""""""""""""""""""""""""""""""""""""""""""""

First, run a Scanpy pipeline on your expression matrix using cbSeurat::

  cbScanpy -e myExpressionMatrix.tsv.gz -n my-scanpy-dataset -o scanpy-out -m cell-annotations.tsv

Step 2: Build a Cell Browser
""""""""""""""""""""""""""""

Next, go into the output directory specified in the ``cbScanpy`` command and build your cell browser::

  cd scanpy-out
  cbBuild -o ~/public_html/cb

How to configue a basic cbScanpy pipeline
^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^

Running ``cbSeurat`` will run a basic Scanpy pipeline with the default settings. ``cbScanpy`` can be configured through a `scanpy.conf <https://github.com/maximilianh/cellBrowser/blob/master/src/cbPyLib/cellbrowser/sampleConfig/scanpy.conf>`_.

Step 1: Copy a scanpy.conf 
""""""""""""""""""""""""""

cbSeurat can be used to copy down an example scanpy.conf::
 
  cbScanpy --init

Step 2: Edit your seurat.conf
"""""""""""""""""""""""""""""

Now that you have a scanpy.conf in your current directory, open it up and edit it! If this file is in the same 
directory where you are running ``cbScanpy``, it will be automatically picked up. 

How to export the data from Monocle 2 or 3 for use in the Cell Browser
^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^
`Monocle <https://cole-trapnell-lab.github.io/monocle-release/>`_ is an R package that can be used to reconstruct 
transcriptional trajectories. You can export the coordinates, expression data, and metadata from a
Monocle object and then use those files to build a cell browser. These steps assume that you have your Monocle
object loaded into R already and the name of the object is `cds`. 

Step 1: Export expression matrix
""""""""""""""""""""""""""""""""

First, export data in MTX format, since it can handle large matrix sizes. MTX consists of three files: 
(1) a sparse matrix, (2) a file of column/gene names, and (3) a file of row/cell names.

::

  require(Matrix)
  writeMM(exprs(cds), 'matrix.mtx')``
  write.table(as.data.frame(cbind(rownames(exprs(cds)), rownames(exprs(cds)))), file='features.tsv', sep="\t", row.names=F, col.names=F, quote=F)
  write(colnames(exprs(cds)), file = 'barcodes.tsv')

Step 2: Export cell annotations
"""""""""""""""""""""""""""""""

Next, export the cell metadata annotations, which includes Monocle's calculated 'pseudotime':

Monocle2::

  write.table(as(cds@phenoData,"data.frame"), file='meta.tsv', quote=FALSE, sep='\t', col.names = NA)

Monocle3::

  write.table(as(cds@colData,"data.frame"), file='meta.tsv', quote=FALSE, sep='\t', col.names = NA)

Step 3: Export cell coordinates
"""""""""""""""""""""""""""""""

Finally, export the cell coordinates:

Monocle2::

  write.table(t(cds@reducedDimS), file='monocle.coords.tsv', quote=FALSE, sep='\t', col.names = NA)

Monocle3::

  write.table(data.frame(SingleCellExperiment::reducedDims(cds)[["UMAP"]]), file='monocle.coords.tsv', quote=FALSE, sep='\t', col.names = NA)

Step 4: Set up your cellbrowser.conf
""""""""""""""""""""""""""""""""""""

Finally, create the cellbrowser.conf file for your dataset. You can use ``cbBuild --init`` to
place an example cellbrowser.conf (and desc.conf) into your current directory.

You will specifically need to edit these lines to point to the flies that you exported in steps 1-3 above:

::

  exprMatrix="matrix.mtx"
  meta="meta.tsv"
  coords=[
    {
      "file":"monocle.coords.tsv",
      "shortLabel":"Monocle Trajectory",
      "flipY":True,
    },
  ]
  defColorField="Pseudotime"
  
You will still need to set the other `required settings <https://github.com/maximilianh/cellBrowser/blob/master/src/cbPyLib/cellbrowser/sampleConfig/cellbrowser.conf#L1>`_ in your cellbrowser.conf as well



How to export the tree and data from URD for use in the Cell Browser
^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^

`URD <https://github.com/farrellja/URD>`_ is an R package that can be used to reconstruct transcriptional
trajectories and then displaying this trajectory as a branching tree. You can export the tree diagram, 
expression data, and metadata from an URD object from within R and then use the resulting files to 
build a cell browser. 

Step 1: Export cell coordinates for the tree
""""""""""""""""""""""""""""""""""""""""""""

First, we need the coordinates for the cells in relation to the tree::

  write.table(urd_obj@tree$cell.layout, file='urd.coords.tsv', quote=FALSE, sep='\t', col.names = NA)

Step 2: Export line coordinates for the tree
""""""""""""""""""""""""""""""""""""""""""""

Next, we need the coordinates for the lines that make up the tree::

  write.table(urd_obj@tree$tree.layout, file='urd.lines.tsv', quote=FALSE, sep='\t', col.names = NA)

Step 3: Export expression matrix
""""""""""""""""""""""""""""""""

Export data in MTX format, since it can handle large matrix sizes. MTX consists of three files: 
(1) a sparse matrix, (2) a file of column names, and (3) a file of row names.

(1) MTX sparse matrix:

::

  writeMM(urd_obj@count.data, 'matrix.mtx')``

(2) Row names (genes):

::

  write.table(as.data.frame(cbind(rownames(urd_obj@count.data), rownames(urd_obj@count.data))), file='genes.tsv', sep="\t", row.names=F, col.names=F, quote=F)

(3) Column names (samples/cells):

::

  write(colnames(urd_obj@count.data), file = 'barcodes.tsv')

Step 4: Convert MTX to tsv.gz
"""""""""""""""""""""""""""""

It's easiest to specify a single exprMatrix.tsv.gz file in your cellbrowser.conf later,
so we'll convert our exported MTX to tsv via ``cbTool mtx2tsv``::

  cbTool mtx2tsv matrix.mtx genes.tsv barcodes.tsv exprMatrix.tsv.gz

Step 5: Export metadata
"""""""""""""""""""""""

Metadata annotations are also needed for a cell browser::

  write.table(urd_obj@meta, file='meta.tsv', quote=FALSE, sep='\t', col.names = NA)

Step 6: Export tSNE (optional)
""""""""""""""""""""""""""""""

The cell coordinates and lines from steps one and two above satisfy the cell browser's need for a layout, however, 
URD can generate a tSNE layout as part of it's run. You can export these coordinates
for use in the cell browser::

  write.table(urd_obj@tsne.y, file='tsne.coords.tsv', quote=FALSE, sep='\t', col.names = NA)

Step 7: Create your cellbrowser.conf
""""""""""""""""""""""""""""""""""""

Next create the cellbrowser.conf file for your dataset. You can use ``cbBuild --init`` to
place an example cellbrowser.conf (and desc.conf) into your current directory.

You will specifically need to edit these lines to point to the flies that you exported in steps 1-5 above:

::


  exprMatrix="exprMatrix.tsv.gz"

  meta="meta.tsv"

  lineWidth=3
  lineColor="#220011"
  lineAlpha=0.2

  coords=[
    {
      "file":"urd.coords.tsv",
      "lineFile":"urd.lines.tsv",
      "shortLabel":"URD Trajectory",
      "flipY":True,
      "lineFlipY": True
    },
    {
      "file": "tsne.coords.tsv",
      "shortLabel":"tSNE"
    }
  ]
  
You will still need to set the other `required settings <https://github.com/maximilianh/cellBrowser/blob/master/src/cbPyLib/cellbrowser/sampleConfig/cellbrowser.conf#L1>`_ in your cellbrowser.conf as well

How to start the webserver without building datasets
^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^

If you have stopped the built-in webserver and want to start it again, without rebuilding the entire dataset, use the cbUpgrade tool:

  cbUpgrade -o /myHtmlFiles -p 8888

How to visualize single-cell ATAC-seq data in the Cell Browser
^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^

The Cell Browser supports single-cell ATAC-seq data. It requires the same files that a standard dataset needs with the added requirement of knowing the gene models to enable searching for peaks around genes. Typically ATAC-seq data includes inferred gene signal analysis as well, so the gene models used for that should be the same used here.

Step 1: Gather required files
"""""""""""""""""""""""""""""

You will the following three files:

* Expression matrix with cell names as columns and peak ranges as rows. 
* Cell annotations/metadata
* Layout coordinats (e.g. UMAP)

The peaks must be encoded in the expression matrix in the format chr:start-end, e.g. "chr1:1000-2000".

Step 2: Download the gene model files
"""""""""""""""""""""""""""""""""""""

Pick a current gene model version, either by asking the authors or use current
one. Use ``cbGenes fetch`` to list the gene model files we have prebuilt for you at UCSC, then
use ``cbGenes fetch`` followed by the name of the file to download it. Also download the
gene symbol <-> ID mapping to the user can search for both gene IDs and gene symbols.

Examples:

::

 cbGenes fetch gencode-34        # geneId -> symbol mapping for human gencode relase 34
 cbGenes fetch hg38.gencode-34   # gene -> chrom mapping for human gencode relase 34

Both files are required for this to work.

We provide a few odd gene model files, e.g. C. elegans or brine shrimp, these are documented at 
https://cells-test.gi.ucsc.edu/downloads/cellbrowserData/genes/README.txt

Step 3: Set up your cellbrowser.conf
""""""""""""""""""""""""""""""""""""

You will need to add the following lines to your ``cellbrowser.conf``:

::

 atacSearch = "hg38.gencode-34" # Version downloaded in Step 3 combined with the UCSC assembly name
 geneLabel = "Peak" 

You will still need to set the other `required settings <https://github.com/maximilianh/cellBrowser/blob/master/src/cbPyLib/cellbrowser/sampleConfig/cellbrowser.conf#L1>`_ in your cellbrowser.conf as well

Step 5: Build your Cell Browser
"""""""""""""""""""""""""""""""

After all is set up, build your cell browser:

::

 cbBuild -o alpha

How to convert your BioConductoR SpatialExperiment object into a SeuratObject
^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^

Step 1: Install the SpatialExperiment package
"""""""""""""""""""""""""""""""""""""""""""""

Launch the R REPL CLI and install these, if needed
::::::::::::::::::::::::::::::::::::::::::::::::::

  install.packages("BiocManager")
  BiocManager::install("GenomeInfoDb")
  BiocManager::install("SpatialExperiment")
  library(GenomeInfoDb)
  library(SpatialExperiment)
  library(Seurat)


Step 2: Import your SpatialExperiment .RDS object
"""""""""""""""""""""""""""""""""""""""""""""""""
Manually extract the data elements we need
::::::::::::::::::::::::::::::::::::::::::
   spe <- readRDS("your_file.rds")

   # Extract the pieces we need
   counts <- counts(spe)
   coords <- spatialCoords(spe)
   metadata <- colData(spe)


Step 3: Manually build a new SeuratObject
"""""""""""""""""""""""""""""""""""""""""
We also need to wrangle the spatial coordinates::


 # Create Seurat object
 seurat_obj <- CreateSeuratObject(
   counts = counts,
   meta.data = as.data.frame(metadata)
 )

 # Add spatial coordinates
 # Note: Seurat expects specific column names for spatial data
 coords_df <- as.data.frame(coords)
 colnames(coords_df) <- c("imagerow", "imagecol")  # Seurat's expected names

 # Add to Seurat's images slot (this part depends on your spatial technology)
 # For now, just add as metadata
 seurat_obj@meta.data$imagerow <- coords_df[colnames(seurat_obj), "imagerow"]
 seurat_obj@meta.data$imagecol <- coords_df[colnames(seurat_obj), "imagecol"]


Step 5: Process the SeuratObject's Raw Imported Data
""""""""""""""""""""""""""""""""""""""""""""""""""""
These are standard steps in Seurat workflows::

   seurat_obj <- NormalizeData(seurat_obj)
   seurat_obj <- FindVariableFeatures(seurat_obj)
   seurat_obj <- ScaleData(seurat_obj)
   seurat_obj <- RunPCA(seurat_obj)

Step 5: Save the SeuratObject
"""""""""""""""""""""""""""""
::
   saveRDS(seurat_obj, "converted_seurat_object.rds")


Step 5: Run cbImportSeurat
""""""""""""""""""""""""""
The new spatial coordinates have been appended as two extra columns in the
exported meta.tsv table, so after running cbImportSeurat you will need to
create a separate spatial.coords.tsv table::

   # Check column names and column numbers
   csvcut -n -t meta.tsv
   # Use the last two columns of meta.tsv
   cut -f 1,__,__ meta.tsv > spatial.coords.tsv

Step 5: Edit cellbrowser.conf to include New Spatial Transcriptomics coords file
""""""""""""""""""""""""""""""""""""""""""""""""""""""""""""""""""""""""""""""""
Customize and insert this additional first line in the list of
coords file:

coords=[  {"file": "spatial.coords.tsv", "shortLabel": "Visium"},
  {"file": "umap.coords.tsv", "shortLabel": "Seurat umap"},
  {"file": "pca.coords.tsv", "shortLabel": "Seurat pca"}]










 
