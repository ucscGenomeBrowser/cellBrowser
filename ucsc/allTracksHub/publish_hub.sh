#!/bin/bash
# Publish all-tracks hub + unpublished track files under htdocs-cells (cells-test).
# Skips excluded assemblies (hub_config.json exclude_assemblies).
set -euo pipefail

ln -sfn /hive/data/inside/cells/all-tracks-hub /usr/local/apache/htdocs-cells/all-tracks-hub

# extra_collections track sources (served at their datasets-relative path): one
# directory symlink per top-level source dir publishes all of their track files.
# catlas/ is also a Cell Browser collection, so htdocs-cells/catlas is a real directory
# (cbBuild output). Link <dataset>/tracks into it only for the catlas datasets the hub
# uses (extra_collections roots): cbPush catlas copies whatever is linked here, and the
# RR push follows the links, so unused downloads must not be linked.
for ds in $(python3 -c 'import json; c=json.load(open("'"$(dirname "$0")"'/hub_config.json")); print("\n".join(sorted({r["path"].split("/")[1] for e in c["extra_collections"] for r in e["roots"] if r["path"].startswith("catlas/")})))'); do
    mkdir -p "/usr/local/apache/htdocs-cells/catlas/$ds"
    ln -sfn "/hive/data/inside/cells/datasets/catlas/$ds/tracks" "/usr/local/apache/htdocs-cells/catlas/$ds/tracks"
done
ln -sfn /hive/data/inside/cells/datasets/allen-brain-science /usr/local/apache/htdocs-cells/allen-brain-science

mkdir -p "/usr/local/apache/htdocs-cells/neuro-degen-atac"
ln -sf "/hive/data/inside/cells/datasets/neuro-degen-atac/peaks.bb" "/usr/local/apache/htdocs-cells/neuro-degen-atac/peaks.bb"
mkdir -p "/usr/local/apache/htdocs-cells/tabula-sapiens/all/v1_2021-04-21/gb_wrangling/barCharts"
ln -sf "/hive/data/inside/cells/datasets/tabula-sapiens/all/v1_2021-04-21/gb_wrangling/barCharts/annotation.barChart.bb" "/usr/local/apache/htdocs-cells/tabula-sapiens/all/v1_2021-04-21/gb_wrangling/barCharts/annotation.barChart.bb"
ln -sf "/hive/data/inside/cells/datasets/tabula-sapiens/all/v1_2021-04-21/gb_wrangling/barCharts/organ.barChart.bb" "/usr/local/apache/htdocs-cells/tabula-sapiens/all/v1_2021-04-21/gb_wrangling/barCharts/organ.barChart.bb"
mkdir -p "/usr/local/apache/htdocs-cells/mouse-dev-brain/hub_out"
ln -sf "/hive/data/inside/cells/datasets/mouse-dev-brain/hub_out/barChart.bb" "/usr/local/apache/htdocs-cells/mouse-dev-brain/hub_out/barChart.bb"
mkdir -p "/usr/local/apache/htdocs-cells/mouse-epi-juv-brain/h3k27me3"
ln -sf "/hive/data/inside/cells/datasets/mouse-epi-juv-brain/h3k27me3/GeneCaRNA_lncRNA_genes.bb" "/usr/local/apache/htdocs-cells/mouse-epi-juv-brain/h3k27me3/GeneCaRNA_lncRNA_genes.bb"

echo "published hub + 5 files"
