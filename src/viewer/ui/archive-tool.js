/** 印刷時のページの見た目を固定した PDF/A-2b をローカルで作成する。 */
import { disposeCanvas, renderReviewPage } from "../pdf-review.js";
import { t } from "../../common/i18n.js";

const xmp = `<?xpacket begin="﻿" id="W5M0MpCehiHzreSzNTczkc9d"?>
<x:xmpmeta xmlns:x="adobe:ns:meta/">
  <rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">
    <rdf:Description rdf:about="" xmlns:pdfaid="http://www.aiim.org/pdfa/ns/id/">
      <pdfaid:part>2</pdfaid:part><pdfaid:conformance>B</pdfaid:conformance>
    </rdf:Description>
  </rdf:RDF>
</x:xmpmeta>
<?xpacket end="w"?>`;

export async function archivePdf(doc, dpi, progress, signal) {
  if (![150, 200, 300].includes(dpi)) { throw new Error(t("archivetoo_003")); }
  const { PDFDocument, PDFName, PDFString, PDFHexString, PDFNumber } = await import("../../lib/pdf-lib.esm.min.js");
  const color = await fetch(new URL("../../vendor/compact-icc/sRGB-v2-micro.icc", import.meta.url));
  if (!color.ok) { throw new Error(t("archivetoo_004")); }
  const pdf = await PDFDocument.create({ updateMetadata: false });
  const context = pdf.context;
  const icc = context.register(context.flateStream(new Uint8Array(await color.arrayBuffer()), { N: 3 }));
  const intent = context.register(context.obj({
    Type: "OutputIntent", S: "GTS_PDFA1", OutputConditionIdentifier: PDFString.of("sRGB IEC61966-2.1"),
    RegistryName: PDFString.of("http://www.color.org"), DestOutputProfile: icc,
  }));
  pdf.catalog.set(PDFName.of("OutputIntents"), context.obj([intent]));
  const metadata = context.stream(new TextEncoder().encode(xmp), { Type: "Metadata", Subtype: "XML" });
  pdf.catalog.set(PDFName.of("Metadata"), context.register(metadata));
  const fileId = PDFHexString.of(crypto.randomUUID().replaceAll("-", ""));
  context.trailerInfo.ID = context.obj([fileId, fileId]);
  for (let n = 1; n <= doc.numPages; n++) {
    signal?.throwIfAborted();
    progress?.(t("pdftoolope_012", n, doc.numPages));
    const { base, canvas } = await renderReviewPage(doc, n, { scale: dpi / 72, longest: 6000 });
    try {
      const blob = await new Promise(resolve => canvas.toBlob(resolve, "image/png"));
      if (!blob) { throw new Error(t("bookbindin_097")); }
      const image = await pdf.embedPng(await blob.arrayBuffer());
      // 大判ページもMediaBoxの座標範囲内に収め、物理寸法はUserUnitで保つ。
      const unit = Math.max(1, Math.ceil(Math.max(base.width, base.height) / 14400));
      if (unit > 75000 || Math.min(base.width, base.height) / unit < 1) {
        throw new Error(t("archivetoo_005", n));
      }
      const width = base.width / unit, height = base.height / unit;
      const sheet = pdf.addPage([width, height]);
      if (unit !== 1) { sheet.node.set(PDFName.of("UserUnit"), PDFNumber.of(unit)); }
      sheet.drawImage(image, { x: 0, y: 0, width, height });
    } finally { disposeCanvas(canvas); }
  }
  signal?.throwIfAborted();
  return pdf.save({ useObjectStreams: false, updateFieldAppearances: false });
}
