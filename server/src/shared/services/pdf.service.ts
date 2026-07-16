import PDFDocument from 'pdfkit';
import fs from 'fs';
import path from 'path';
import { RECEIPTS_DIR } from '../config/storage';
import { numberToWords } from '../utils/number-to-words';
import { TAKEAWAY_SURCHARGE } from '../config/pricing';

export interface ReceiptItem {
  name: string;
  quantity: number;
  unitPrice: number;
  subtotal: number;
  isTakeaway: boolean;
  includesTaper: boolean;
}

export interface ReceiptData {
  receiptId: string;
  documentNumber: string; // Serie-correlativo, ej. B001-00000123
  tableNumber: number | null;
  isTakeaway: boolean;
  documentType: string;
  customerDocument: string | null;
  customerName: string | null;
  items: ReceiptItem[];
  grandTotal: number;
  amountPaid: number;
  changeAmount: number;
  method: string;
  createdAt: Date;
}

const RESTAURANT_NAME = 'Cevichería Belsy';
const RESTAURANT_SUBTITLE = 'Restaurante de Mariscos';
// Datos de ejemplo/placeholder — reemplazar por los datos reales del negocio.
const RESTAURANT_RUC = '20123456789';
const RESTAURANT_ADDRESS = 'Av. Los Mariscos 456, Chorrillos - Lima, Perú';
const IGV_RATE = 0.18;

const METHOD_LABEL: Record<string, string> = {
  CASH: 'EFECTIVO',
  QR: 'YAPE / PLIN',
  YAPE: 'YAPE',
  MERCADOPAGO: 'MERCADO PAGO',
};

export async function generateReceiptPdf(data: ReceiptData): Promise<string> {
  const dateStr = data.createdAt.toISOString().split('T')[0];
  const storageDir = path.join(RECEIPTS_DIR, dateStr as string);
  fs.mkdirSync(storageDir, { recursive: true });

  const filePath = path.join(storageDir, `${data.receiptId}.pdf`);

  const opGravada = data.grandTotal / (1 + IGV_RATE);
  const igv = data.grandTotal - opGravada;

  await new Promise<void>((resolve, reject) => {
    const doc = new PDFDocument({ size: 'A5', margin: 30 });
    const stream = fs.createWriteStream(filePath);
    doc.pipe(stream);

    // ── Header ──────────────────────────────────────────────
    doc.fontSize(16).font('Helvetica-Bold').text(RESTAURANT_NAME, { align: 'center' });
    doc.fontSize(9).font('Helvetica').text(RESTAURANT_SUBTITLE, { align: 'center' });
    doc.text(`RUC: ${RESTAURANT_RUC}`, { align: 'center' });
    doc.text(RESTAURANT_ADDRESS, { align: 'center' });
    doc.moveDown(0.5);

    // ── Recuadro tipo de documento + numeración ───────────────
    const docLabel = data.documentType === 'FACTURA'
      ? 'FACTURA ELECTRÓNICA'
      : 'BOLETA DE VENTA ELECTRÓNICA';
    const boxTop = doc.y;
    const boxWidth = 335;
    const boxX = (doc.page.width - boxWidth) / 2;
    doc.rect(boxX, boxTop, boxWidth, 42).lineWidth(1).stroke();
    doc.fontSize(10).font('Helvetica-Bold').text(docLabel, boxX, boxTop + 7, { width: boxWidth, align: 'center' });
    doc.fontSize(12).font('Helvetica-Bold').text(data.documentNumber, boxX, boxTop + 22, { width: boxWidth, align: 'center' });
    doc.y = boxTop + 42;
    doc.moveDown(0.6);

    // ── Info block ───────────────────────────────────────────
    const dtStr = data.createdAt.toLocaleString('es-PE', { timeZone: 'America/Lima' });
    doc.fontSize(9).font('Helvetica');
    doc.text(`Fecha de emisión: ${dtStr}`);
    doc.text(data.isTakeaway ? 'Modalidad: Para Llevar' : `Mesa: ${data.tableNumber}`);
    doc.text(`Forma de pago: ${METHOD_LABEL[data.method] ?? data.method}`);
    const idLabel = data.documentType === 'FACTURA' ? 'RUC' : 'DNI';
    doc.text(`Cliente: ${data.customerName || 'Cliente varios'}`);
    doc.text(`${idLabel}: ${data.customerDocument ?? '-'}`);
    doc.moveDown(0.5);

    // ── Items table header ───────────────────────────────────
    const col = { desc: 30, qty: 220, price: 265, sub: 320 };
    doc.fontSize(9).font('Helvetica-Bold');
    const headerY = doc.y;
    doc.text('Descripción', col.desc, headerY, { width: 185 });
    doc.text('Cant.', col.qty, headerY, { width: 40, align: 'right' });
    doc.text('P.Unit', col.price, headerY, { width: 50, align: 'right' });
    doc.text('Subtotal', col.sub, headerY, { width: 60, align: 'right' });

    doc.moveTo(30, doc.y + 2).lineTo(390, doc.y + 2).lineWidth(0.5).stroke();
    doc.moveDown(0.4);

    // ── Items rows ───────────────────────────────────────────
    // El recargo de taper viene incluido en unitPrice/subtotal del plato
    // (unitPriceFor en Hme-02); aquí se desglosa como línea propia para que
    // la boleta/factura muestre la cantidad de tapers cobrados por separado.
    doc.fontSize(9).font('Helvetica');
    let taperQty = 0;
    for (const item of data.items) {
      const hasTaperSurcharge = item.isTakeaway && item.includesTaper;
      const dishUnitPrice = hasTaperSurcharge ? item.unitPrice - TAKEAWAY_SURCHARGE : item.unitPrice;
      const dishSubtotal  = dishUnitPrice * item.quantity;
      if (hasTaperSurcharge) taperQty += item.quantity;

      const rowY = doc.y;
      const label = item.name + (item.isTakeaway ? ' (llevar)' : '');
      doc.text(label, col.desc, rowY, { width: 185 });
      doc.text(String(item.quantity), col.qty, rowY, { width: 40, align: 'right' });
      doc.text(`S/ ${dishUnitPrice.toFixed(2)}`, col.price, rowY, { width: 50, align: 'right' });
      doc.text(`S/ ${dishSubtotal.toFixed(2)}`, col.sub, rowY, { width: 60, align: 'right' });
      doc.moveDown(0.1);
    }

    if (taperQty > 0) {
      const taperSubtotal = taperQty * TAKEAWAY_SURCHARGE;
      const rowY = doc.y;
      doc.text('Taper (para llevar)', col.desc, rowY, { width: 185 });
      doc.text(String(taperQty), col.qty, rowY, { width: 40, align: 'right' });
      doc.text(`S/ ${TAKEAWAY_SURCHARGE.toFixed(2)}`, col.price, rowY, { width: 50, align: 'right' });
      doc.text(`S/ ${taperSubtotal.toFixed(2)}`, col.sub, rowY, { width: 60, align: 'right' });
      doc.moveDown(0.1);
    }

    doc.moveTo(30, doc.y + 2).lineTo(390, doc.y + 2).lineWidth(0.5).stroke();
    doc.moveDown(0.5);

    // ── Totals (IGV desglosado, precios con IGV incluido) ─────
    // Restaurar el cursor X al margen izquierdo: la tabla de ítems posiciona
    // el texto con columnas explícitas y deja doc.x desplazado a la derecha,
    // lo que angosta el ancho disponible para align:'right' y envuelve mal el texto.
    doc.x = doc.page.margins.left;
    doc.fontSize(9).font('Helvetica');
    doc.text(`Op. Gravada: S/ ${opGravada.toFixed(2)}`, { align: 'right' });
    doc.text(`I.G.V. (18%): S/ ${igv.toFixed(2)}`, { align: 'right' });
    doc.fontSize(11).font('Helvetica-Bold');
    doc.text(`Importe Total: S/ ${data.grandTotal.toFixed(2)}`, { align: 'right' });
    doc.fontSize(8).font('Helvetica-Oblique');
    doc.text(numberToWords(data.grandTotal), { align: 'right' });
    doc.fontSize(9).font('Helvetica');
    doc.text(`Monto recibido: S/ ${data.amountPaid.toFixed(2)}`, { align: 'right' });
    doc.text(`Vuelto: S/ ${data.changeAmount.toFixed(2)}`, { align: 'right' });
    doc.moveDown(0.5);

    // ── Leyenda tributaria ─────────────────────────────────────
    doc.fontSize(7).font('Helvetica').text(
      'Representación impresa de la boleta/factura electrónica',
      { align: 'center' },
    );
    doc.moveDown(0.5);

    doc.fontSize(10).font('Helvetica').text('¡Gracias por su preferencia!', { align: 'center' });

    doc.end();
    stream.on('finish', resolve);
    stream.on('error', reject);
  });

  return filePath;
}
