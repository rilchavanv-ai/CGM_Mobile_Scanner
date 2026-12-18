// GS1 Application Identifier (AI) parsing shared by the browser UI and the Excel exporter.
// Supports both human-readable "(01)...(17)..." strings and raw element strings
// (GS1-128 / GS1 DataMatrix / GS1 QR) separated by FNC1 (ASCII 0x1D).

const AI_TABLE = {
  // Fixed length AIs
  '00': 18, '01': 14, '02': 14, '11': 6, '12': 6, '13': 6, '15': 6, '16': 6, '17': 6, '20': 2,
  '402': 17, '410': 13, '411': 13, '412': 13, '413': 13, '414': 13, '415': 13, '416': 13, '417': 13,
  '422': 3, '426': 3, '7001': 13, '7003': 10, '7006': 6, '8005': 6, '8006': 18, '8018': 18,
  // Variable length AIs (terminated by FNC1/GS or end of data)
  '10': null, '21': null, '22': null, '30': null, '37': null, '90': null, '91': null,
  '240': null, '241': null, '250': null, '251': null, '253': null, '254': null, '255': null,
  '400': null, '401': null, '403': null, '420': null, '421': null, '423': null, '425': null,
  '7002': null, '7004': null, '7005': null, '7007': null, '8013': null,
};

const AI_LABELS = {
  '00': 'SSCC',
  '01': 'GTIN',
  '02': 'GTIN of contained trade items',
  '10': 'Batch / Lot',
  '11': 'Production Date',
  '12': 'Due Date',
  '13': 'Packaging Date',
  '15': 'Best Before Date',
  '16': 'Sell By Date',
  '17': 'Expiry Date',
  '20': 'Internal Product Variant',
  '21': 'Serial Number',
  '22': 'CPV',
  '30': 'Variable Count',
  '37': 'Count of Trade Items',
  '240': 'Additional Product ID',
  '241': 'Customer Part Number',
  '250': 'Secondary Serial Number',
  '251': 'Reference to Source Entity',
  '400': 'Customer Purchase Order Number',
  '410': 'Ship To Location GLN',
  '414': 'GLN of Location',
  '420': 'Ship To Postal Code',
  '7003': 'Expiration Date and Time',
  '8018': 'Global Service Relation Number',
};

const GS = String.fromCharCode(29);

function formatGS1Date(value) {
  if (!/^\d{6}$/.test(value)) return value;
  const year = 2000 + Number(value.slice(0, 2));
  const month = Number(value.slice(2, 4));
  const day = Number(value.slice(4, 6));
  if (month < 1 || month > 12) return value;
  if (day === 0) {
    // GS1 allows day "00" meaning "last day of the month"
    const lastDay = new Date(Date.UTC(year, month, 0)).getUTCDate();
    return `${year}-${String(month).padStart(2, '0')}-${String(lastDay).padStart(2, '0')}`;
  }
  if (day > 31) return value;
  return `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

function lookupAI(ai) {
  if (Object.prototype.hasOwnProperty.call(AI_TABLE, ai)) return AI_TABLE[ai];
  // 310n..369n measurement AIs are always fixed at 6 digits
  if (/^3[1-6]\d{2}$/.test(ai)) return 6;
  return undefined;
}

function resolveAI(data, index) {
  for (const size of [2, 3, 4]) {
    const candidate = data.slice(index, index + size);
    if (candidate.length !== size) continue;
    const length = lookupAI(candidate);
    if (length !== undefined) return { ai: candidate, length };
  }
  return null;
}

function cleanRaw(raw) {
  let s = String(raw == null ? '' : raw).trim();
  if (s.startsWith(']C1') || s.startsWith(']e0') || s.startsWith(']Q3')) s = s.slice(3);
  return s;
}

function parseParenthesised(value) {
  const fields = [];
  const re = /\((\d{2,4})\)([^(]*)/g;
  let match;
  let consumed = 0;
  let valid = true;
  while ((match = re.exec(value)) !== null) {
    const ai = match[1];
    if (lookupAI(ai) === undefined) {
      valid = false;
      break;
    }
    fields.push({ ai, value: match[2].trim() });
    consumed = re.lastIndex;
  }
  if (!valid || fields.length === 0) return null;
  if (value.slice(consumed).trim().length > 0) return null;
  return fields;
}

function parseElementString(value) {
  let data = value.replace(/\r?\n/g, '');
  // GS1-128 sometimes carries the FNC1 character before the first AI
  if (data.startsWith(GS)) data = data.slice(1);
  const fields = [];
  let index = 0;
  while (index < data.length) {
    if (data[index] === GS) {
      index += 1;
      continue;
    }
    const ai = resolveAI(data, index);
    if (!ai) return null;
    index += ai.ai.length;
    let fieldValue = '';
    if (ai.length === null) {
      let end = data.indexOf(GS, index);
      if (end === -1) end = data.length;
      fieldValue = data.slice(index, end);
      index = end;
      if (fieldValue.length === 0) return null;
    } else {
      fieldValue = data.slice(index, index + ai.length);
      if (fieldValue.length !== ai.length) return null;
      index += ai.length;
    }
    fields.push({ ai: ai.ai, value: fieldValue });
  }
  return fields.length > 0 ? fields : null;
}

const PRIMARY_AIS = new Set([
  '00', '01', '02', '10', '11', '13', '15', '17', '21', '30', '37',
  '240', '310', '320', '330', '340', '350', '360', '400', '410', '414', '420', '7003', '8006',
]);

function toResult(fields, source) {
  const result = {
    isGs1: true,
    source,
    gtin: null,
    batch: null,
    expiry: null,
    productionDate: null,
    serial: null,
    count: null,
    sscc: null,
    fields: fields.map((f) => ({
      ai: f.ai,
      label: AI_LABELS[f.ai] || `AI ${f.ai}`,
      value: ['11', '12', '13', '15', '16', '17'].includes(f.ai) ? formatGS1Date(f.value) : f.value,
    })),
  };
  for (const field of result.fields) {
    switch (field.ai) {
      case '01':
      case '02':
        if (!result.gtin) result.gtin = field.value;
        break;
      case '10':
        if (!result.batch) result.batch = field.value;
        break;
      case '17':
      case '15':
      case '16':
        if (!result.expiry) result.expiry = field.value;
        break;
      case '11':
        if (!result.productionDate) result.productionDate = field.value;
        break;
      case '21':
        if (!result.serial) result.serial = field.value;
        break;
      case '30':
        if (!result.count) result.count = field.value;
        break;
      case '00':
        if (!result.sscc) result.sscc = field.value;
        break;
      default:
        break;
    }
  }
  return result;
}

/**
 * Parse GS1 application identifiers out of a scanned code.
 * Returns null when the payload is not a GS1 element string.
 *
 * @param {string} raw decoded barcode payload
 * @param {{ format?: string, allowRaw?: boolean }} [options]
 * @returns {null | { isGs1: boolean, gtin: string|null, batch: string|null,
 *   expiry: string|null, productionDate: string|null, serial: string|null,
 *   count: string|null, sscc: string|null, fields: { ai: string, label: string, value: string }[] }}
 */
export function parseGs1(raw, options = {}) {
  const value = cleanRaw(raw);
  if (!value) return null;

  if (value.startsWith('(')) {
    const fields = parseParenthesised(value);
    return fields ? toResult(fields, 'hri') : null;
  }

  const format = (options.format || '').toUpperCase();
  const allowRaw = options.allowRaw !== false;
  if (!allowRaw) return null;

  const looksLikeGs1 =
    value.includes(GS) ||
    value.startsWith(']C1') ||
    /^01\d{14}/.test(value) ||
    format === 'CODE_128' ||
    format === 'DATA_MATRIX' ||
    format === 'CODE_39';
  if (!looksLikeGs1) return null;

  const fields = parseElementString(value);
  if (!fields) return null;
  if (!PRIMARY_AIS.has(fields[0].ai) && fields[0].ai.length > 2) return null;
  return toResult(fields, 'raw');
}

/**
 * Formats a scanned GTIN (8/12/13/14 digits) into a GTIN-14 string.
 */
export function normalizeGtin(code) {
  const digits = String(code || '').replace(/[^0-9]/g, '');
  if (digits.length === 14) return digits;
  if (digits.length === 13 || digits.length === 12 || digits.length === 8) {
    return digits.padStart(13, '0').padStart(14, '0');
  }
  return null;
}

/**
 * Derives display-ready product info from a scan result payload.
 * @param {string} raw
 * @param {string} format
 */
export function describeScan(raw, format) {
  const parsed = parseGs1(raw, { format });
  if (parsed) {
    // A GS1 payload without AI (01) may still be a plain GTIN, fall back gracefully.
    return parsed;
  }
  const digits = String(raw || '').replace(/[^0-9]/g, '');
  const isRetailDigitCode =
    ['EAN_13', 'EAN_8', 'UPC_A', 'UPC_E', 'ITF'].includes(format) ||
    (digits.length === 13 && digits === String(raw).trim());
  if (isRetailDigitCode && digits.length >= 8) {
    return {
      isGs1: false,
      source: 'retail',
      gtin: normalizeGtin(digits),
      batch: null,
      expiry: null,
      productionDate: null,
      serial: null,
      count: null,
      sscc: null,
      fields: [{ ai: '01', label: 'GTIN', value: normalizeGtin(digits) || digits }],
    };
  }
  return null;
}
