// Convierte un monto en soles a su representación en letras, tal como aparece
// en el pie de una boleta/factura peruana real (ej. "SON: OCHENTA Y CINCO CON
// 50/100 SOLES"). Soporta montos de 0 a 999,999.99, más que suficiente para
// una cuenta de restaurante.

const UNIDADES = [
  '', 'UNO', 'DOS', 'TRES', 'CUATRO', 'CINCO', 'SEIS', 'SIETE', 'OCHO', 'NUEVE',
  'DIEZ', 'ONCE', 'DOCE', 'TRECE', 'CATORCE', 'QUINCE', 'DIECISÉIS', 'DIECISIETE',
  'DIECIOCHO', 'DIECINUEVE', 'VEINTE',
];

const DECENAS = [
  '', '', '', 'TREINTA', 'CUARENTA', 'CINCUENTA', 'SESENTA', 'SETENTA', 'OCHENTA', 'NOVENTA',
];

const CENTENAS = [
  '', 'CIENTO', 'DOSCIENTOS', 'TRESCIENTOS', 'CUATROCIENTOS', 'QUINIENTOS',
  'SEISCIENTOS', 'SETECIENTOS', 'OCHOCIENTOS', 'NOVECIENTOS',
];

function convertHundreds(n: number): string {
  if (n === 0) return '';
  if (n === 100) return 'CIEN';
  if (n < 21) return UNIDADES[n] as string;
  if (n < 30) return 'VEINTI' + (UNIDADES[n - 20] as string);
  if (n < 100) {
    const d = Math.floor(n / 10);
    const u = n % 10;
    return (DECENAS[d] as string) + (u > 0 ? ' Y ' + UNIDADES[u] : '');
  }
  const c = Math.floor(n / 100);
  const rest = n % 100;
  return (CENTENAS[c] as string) + (rest > 0 ? ' ' + convertHundreds(rest) : '');
}

function convertThousands(n: number): string {
  if (n === 0) return 'CERO';
  if (n < 1000) return convertHundreds(n);

  const miles = Math.floor(n / 1000);
  const resto = n % 1000;
  const milesText = miles === 1 ? 'MIL' : `${convertHundreds(miles)} MIL`;
  return resto > 0 ? `${milesText} ${convertHundreds(resto)}` : milesText;
}

export function numberToWords(amount: number): string {
  const rounded = Math.round(amount * 100) / 100;
  const integerPart = Math.floor(rounded);
  const decimalPart = Math.round((rounded - integerPart) * 100);
  const decimalStr = String(decimalPart).padStart(2, '0');

  return `SON: ${convertThousands(integerPart)} CON ${decimalStr}/100 SOLES`;
}
