/** Title, authors and cover read from inside a book file, in the browser. */
import { BookDetails } from './folderBooks';

export interface FileDetails extends BookDetails {
  cover?: Blob | null;
}

/** Shrinks a cover to the size Nimbus stores (400px wide, JPEG), or to another width. */
export async function coverThumbnail(image: Blob, maxWidth = 400): Promise<Blob> {
  const bitmap = await createImageBitmap(image);
  const width = Math.min(maxWidth, bitmap.width);
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = Math.round((bitmap.height * width) / bitmap.width);
  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close();
  return new Promise((resolve, reject) =>
    canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('Could not encode cover'))), 'image/jpeg', 0.85),
  );
}

/** foliate and pdf.js give names as a string, `{name}`, a language map or a list of these. */
function names(value: any): string[] {
  if (!value) return [];
  if (typeof value === 'string') return [value.trim()].filter(Boolean);
  if (Array.isArray(value)) return value.flatMap(names);
  if (value.name) return names(value.name);
  return names(Object.values(value)[0]);
}

async function pdfDetails(data: Uint8Array, coverWidth: number): Promise<FileDetails> {
  const pdfjs = await import('pdfjs-dist');
  pdfjs.GlobalWorkerOptions.workerSrc = new URL('pdfjs-dist/build/pdf.worker.min.mjs', import.meta.url).toString();
  const doc = await pdfjs.getDocument({ data }).promise;
  try {
    const info: any = (await doc.getMetadata()).info || {};
    const page = await doc.getPage(1);
    const base = page.getViewport({ scale: 1 });
    const viewport = page.getViewport({ scale: coverWidth / base.width });
    const canvas = document.createElement('canvas');
    canvas.width = viewport.width;
    canvas.height = viewport.height;
    await page.render({ canvasContext: canvas.getContext('2d')!, viewport }).promise;
    const cover = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.85));
    return { title: names(info.Title)[0], authors: names(info.Author), cover };
  } finally {
    await doc.destroy();
  }
}

export async function readFileDetails(bytes: Uint8Array, filename: string, coverWidth = 400): Promise<FileDetails> {
  if (/\.pdf$/i.test(filename)) return pdfDetails(bytes.slice(), coverWidth);
  const { makeBook } = await import('foliate-js/view.js');
  const book = await makeBook(new File([bytes.slice().buffer], filename));
  const meta = book.metadata || {};
  const image: Blob | null = (await book.getCover?.()) || null;
  return {
    title: names(meta.title)[0],
    authors: names(meta.author),
    language: names(meta.language)[0] || null,
    tags: names(meta.subject),
    cover: image ? await coverThumbnail(image, coverWidth) : null,
  };
}
