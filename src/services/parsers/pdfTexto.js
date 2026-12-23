export async function textoDePdf(buffer, opts = {}) {
  const { default: pdfParse } = await import('pdf-parse/lib/pdf-parse.js');
  return pdfParse(new Uint8Array(buffer), opts);
}
