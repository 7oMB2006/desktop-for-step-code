import { crc32, deflateRawSync } from 'node:zlib';

const O = 'http://schemas.openxmlformats.org';
const W = `${O}/wordprocessingml/2006/main`, R = `${O}/officeDocument/2006/relationships`;
const A = `${O}/drawingml/2006/main`, P = `${O}/drawingml/2006/wordprocessingDrawing`;
const PKG = `${O}/package/2006/relationships`;

export const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAIAAAACAQAAAABazTCJAAAADElEQVQI12M4wHAAAAMEAYHFO6KpAAAAAElFTkSuQmCC', 'base64');

export function imageSvg(external = '') {
  return `<svg xmlns="http://www.w3.org/2000/svg" width="480" height="360" viewBox="0 0 480 360">
  <title>Gradient and shadow test illustration</title>
  <defs>
    <linearGradient id="tint" x1="0%" y1="0%" x2="0%" y2="100%"><stop stop-color="#e99b62"/><stop offset="1" stop-color="#835640"/></linearGradient>
    <filter id="shadow" x="-20%" y="-20%" width="140%" height="150%"><feDropShadow dy="8" stdDeviation="5" flood-opacity=".32"/></filter>
  </defs>
  <rect width="480" height="360" rx="22" fill="#e8d3a9"/>
  <circle cx="240" cy="165" r="135" fill="#efba7a"/>
  <g fill="url(#tint)" filter="url(#shadow)">
    <circle cx="155" cy="125" r="42"/><circle cx="325" cy="125" r="42"/>
    <ellipse cx="240" cy="285" rx="93" ry="68"/><ellipse cx="240" cy="185" rx="110" ry="98"/>
  </g>
  <ellipse cx="240" cy="218" rx="59" ry="43" fill="#f5cb91"/>
  <circle cx="198" cy="178" r="10" fill="#36251e"/><circle cx="282" cy="178" r="10" fill="#36251e"/>
  <ellipse cx="240" cy="205" rx="13" ry="8" fill="#36251e"/>
  <path d="M225 228Q240 240 255 228" stroke="#36251e" stroke-width="4" fill="none" stroke-linecap="round"/>
  <path d="M165 265Q240 297 315 265L306 295Q240 319 174 295Z" fill="#b13b43"/>
  ${external ? `<image href="${external}" width="100" height="100"/>` : ''}
</svg>`;
}

export function createZip(entries) {
  let position = 0;
  const files = [], central = [];
  for (const [file, input] of entries) {
    const path = Buffer.from(file), source = Buffer.from(input), data = deflateRawSync(source);
    const checksum = crc32(source);
    const info = Buffer.alloc(30), directory = Buffer.alloc(46);
    info.writeUInt32LE(0x04034b50);
    info.writeUInt16LE(20, 4);
    info.writeUInt16LE(8, 8);
    info.writeUInt32LE(checksum, 14);
    info.writeUInt32LE(data.length, 18);
    info.writeUInt32LE(source.length, 22);
    info.writeUInt16LE(path.length, 26);
    directory.writeUInt32LE(0x02014b50);
    directory.writeUInt16LE(20, 4);
    info.copy(directory, 6, 4, 30);
    directory.writeUInt32LE(position, 42);
    files.push(info, path, data);
    central.push(directory, path);
    position += info.length + path.length + data.length;
  }
  const index = Buffer.concat(central), end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(index.length, 12);
  end.writeUInt32LE(position, 16);
  return Buffer.concat([...files, index, end]);
}

export function createDocx({
  external = 'https://example.invalid/linked.png', header = '', drawingImage = imageSvg(), imageExtension = 'svg', body = '',
} = {}) {
  const drawing = (id, title) => `<w:p><w:r><w:drawing><wp:inline><wp:docPr id="1" descr="${title}"/>
    <a:graphic><a:graphicData><a:blip r:embed="${id}"/></a:graphicData></a:graphic></wp:inline></w:drawing></w:r></w:p>`;
  const document = `${header}<w:document xmlns:w="${W}" xmlns:r="${R}" xmlns:wp="${P}" xmlns:a="${A}"><w:body>${body || `
    <w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t>交付报告</w:t></w:r></w:p>
    <w:p><w:r><w:t>在右栏核对交付正文，</w:t></w:r><w:r><w:rPr><w:b/></w:rPr><w:t>重点内容加粗</w:t></w:r><w:r><w:t>。</w:t></w:r></w:p>
    <w:tbl><w:tr><w:tc><w:p><w:r><w:t>文件</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>验收结果</w:t></w:r></w:p></w:tc></w:tr>
      <w:tr><w:tc><w:p><w:r><w:t>交付报告.docx</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>通过</w:t></w:r></w:p></w:tc></w:tr></w:tbl>
    ${drawing('rImage', '内嵌插图')}
    <w:p><w:r><w:t>附注：这里只显示阅读内容。</w:t></w:r></w:p>
    <w:p><w:hyperlink r:id="rLink"><w:r><w:t>只显示链接文字</w:t></w:r></w:hyperlink></w:p>
    ${drawing('rRemote', '外部插图')}
  `}</w:body></w:document>`;
  return createZip([
    ['[Content_Types].xml', `<Types xmlns="${O}/package/2006/content-types">
      <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
      <Default Extension="${imageExtension}" ContentType="${imageExtension === 'svg' ? 'image/svg+xml' : `image/${imageExtension}`}"/>
      <Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
    </Types>`],
    ['_rels/.rels', `<Relationships xmlns="${PKG}"><Relationship Id="rRoot" Type="${R}/officeDocument" Target="word/document.xml"/></Relationships>`],
    ['word/document.xml', document],
    ['word/_rels/document.xml.rels', `<Relationships xmlns="${PKG}">
      <Relationship Id="rImage" Type="${R}/image" Target="media/illustration.${imageExtension}"/>
      <Relationship Id="rLink" Type="${R}/hyperlink" TargetMode="External" Target="${external}"/>
      <Relationship Id="rRemote" Type="${R}/image" TargetMode="External" Target="${external}"/>
    </Relationships>`],
    [`word/media/illustration.${imageExtension}`, drawingImage],
  ]);
}
