// Verifies that the ZXing decoder configuration used by the browser scanner really
// decodes both QR codes and manufacturing 1D barcodes from images.
import test from 'node:test';
import assert from 'node:assert/strict';
import bwipjs from 'bwip-js';
import { PNG } from 'pngjs';
import zxing from '@zxing/library';

const { MultiFormatReader, BarcodeFormat, DecodeHintType, RGBLuminanceSource, BinaryBitmap, HybridBinarizer } = zxing;

const FORMATS = [
  BarcodeFormat.QR_CODE,
  BarcodeFormat.DATA_MATRIX,
  BarcodeFormat.CODE_128,
  BarcodeFormat.CODE_39,
  BarcodeFormat.CODE_93,
  BarcodeFormat.EAN_13,
  BarcodeFormat.EAN_8,
  BarcodeFormat.UPC_A,
  BarcodeFormat.UPC_E,
  BarcodeFormat.ITF,
  BarcodeFormat.CODABAR,
  BarcodeFormat.PDF_417,
];

function buildReader() {
  const hints = new Map();
  hints.set(DecodeHintType.POSSIBLE_FORMATS, FORMATS);
  hints.set(DecodeHintType.TRY_HARDER, true);
  return new MultiFormatReader();
}

async function renderBarcode(text, bcid, opts = {}) {
  return bwipjs.toBuffer({
    bcid,
    text,
    scale: 3,
    height: 18,
    includetext: false,
    backgroundcolor: 'ffffff',
    ...opts,
  });
}

function decodePng(pngBuffer) {
  const png = PNG.sync.read(pngBuffer);
  const luminances = new Float32Array(png.width * png.height);
  for (let i = 0; i < luminances.length; i += 1) {
    const r = png.data[i * 4];
    const g = png.data[i * 4 + 1];
    const b = png.data[i * 4 + 2];
    luminances[i] = 0.299 * r + 0.587 * g + 0.114 * b;
  }
  const source = new RGBLuminanceSource(luminances, png.width, png.height);
  const bitmap = new BinaryBitmap(new HybridBinarizer(source));
  return buildReader().decodeWithState(bitmap, new Map([[DecodeHintType.POSSIBLE_FORMATS, FORMATS]]));
}

test('decodes a QR code payload', async () => {
  const payload = 'https://example.com/product/ABC-123';
  const buffer = await renderBarcode(payload, 'qrcode', { scale: 4 });
  const result = decodePng(buffer);
  assert.equal(result.getText(), payload);
  assert.equal(BarcodeFormat[result.getBarcodeFormat()], 'QR_CODE');
});

test('decodes a Code 128 manufacturing barcode with GS1 data', async () => {
  const payload = '01095011015300031725033110AB-123';
  const buffer = await renderBarcode(payload, 'code128');
  const result = decodePng(buffer);
  assert.equal(result.getText(), payload);
  assert.equal(BarcodeFormat[result.getBarcodeFormat()], 'CODE_128');
});

test('decodes a retail EAN-13 barcode', async () => {
  const payload = '4006381333931';
  const buffer = await renderBarcode(payload, 'ean13', {
    scale: 2,
    height: 30,
    paddingwidth: 10,
    paddingheight: 10,
  });
  const result = decodePng(buffer);
  assert.equal(result.getText(), payload);
  assert.equal(BarcodeFormat[result.getBarcodeFormat()], 'EAN_13');
});
