import { unzipSync, strFromU8 } from 'fflate';

export function unzipXlsx(buffer) {
  return unzipSync(new Uint8Array(buffer));
}

export function readXml(buffer, path) {
  const files = unzipXlsx(buffer);
  const entry = files[path];
  if (!entry) throw new Error(`Missing xlsx part: ${path}`);
  return strFromU8(entry);
}

export function readSharedStrings(buffer) {
  const xml = readXml(buffer, 'xl/sharedStrings.xml');
  const strings = [];
  const re = /<si>([\s\S]*?)<\/si>/g;
  let m;
  while ((m = re.exec(xml)) !== null) {
    const inner = m[1];
    const text = [...inner.matchAll(/<t[^>]*>([\s\S]*?)<\/t>/g)].map((t) => t[1]).join('');
    strings.push(
      text
        .replace(/&lt;/g, '<')
        .replace(/&gt;/g, '>')
        .replace(/&quot;/g, '"')
        .replace(/&apos;/g, "'")
        .replace(/&amp;/g, '&'),
    );
  }
  return strings;
}

/** Returns the displayed value for a cell reference like "B2" from a worksheet XML. */
export function cellValue(sheetXml, strings, ref) {
  const re = new RegExp(`<c r="${ref}"([^>]*)>([\\s\\S]*?)</c>`);
  const m = sheetXml.match(re);
  if (!m) return undefined;
  const attrs = m[1];
  const body = m[2];
  const v = body.match(/<v>([\s\S]*?)<\/v>/);
  if (!v) return '';
  const raw = v[1];
  if (/t="s"/.test(attrs)) return strings[Number(raw)];
  return Number(raw);
}
