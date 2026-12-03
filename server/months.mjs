import { randomUUID } from 'node:crypto';
import { link, mkdir, open, readFile, readdir, unlink } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { HttpError } from '../shared/errors.mjs';
import { parseDataFile, validateGeoJson } from '../shared/geojson.mjs';

export const projectDirectory = fileURLToPath(new URL('../', import.meta.url));
export const defaultDataDirectory = join(projectDirectory, 'data', 'months');
const demoDirectory = join(projectDirectory, 'public', 'demo', 'months');
const fileExtension = '.geojson';

export function getDataDirectory(environment = process.env) {
  const directory = environment.DATA_DIR?.trim();
  return directory ? resolve(projectDirectory, directory) : defaultDataDirectory;
}

async function listEntries(directory) {
  const files = await readdir(directory, { withFileTypes: true }).catch((error) => {
    if (error.code === 'ENOENT') return [];
    throw error;
  });
  const entries = files
    .filter((file) => file.isFile() && file.name.endsWith(fileExtension))
    .map((file) => parseDataFile(file.name))
    .filter(Boolean);

  const ids = new Set();
  for (const entry of entries) {
    if (ids.has(entry.id)) throw new Error(`数据文件 ${entry.fileName} 与其他文件指向同一月份和数据类型。`);
    ids.add(entry.id);
  }
  return entries.sort((a, b) => b.month.localeCompare(a.month) || a.dataset.localeCompare(b.dataset));
}

export async function getMonthSource(dataDirectory) {
  const entries = await listEntries(dataDirectory);
  if (entries.length > 0) return { demo: false, directory: dataDirectory, entries };
  return { demo: true, directory: demoDirectory, entries: await listEntries(demoDirectory) };
}

export function staticMonthUrl(entry, demo) {
  return `${demo ? 'demo' : 'data'}/months/${entry.fileName}`;
}

export async function createCatalog(source, entryUrl = staticMonthUrl) {
  const months = [];
  for (const entry of source.entries) {
    const file = join(source.directory, entry.fileName);
    try {
      const geojson = JSON.parse((await readFile(file, 'utf8')).replace(/^\uFEFF/, ''));
      months.push({
        id: entry.id,
        month: entry.month,
        dataset: entry.dataset,
        count: validateGeoJson(geojson),
        url: entryUrl(entry, source.demo),
      });
    } catch (error) {
      throw new Error(`无法读取月度数据 ${file}。${error.message}`, { cause: error });
    }
  }
  return { demo: source.demo, months };
}

export async function publishEntryLocally(directory, entry, bytes) {
  await mkdir(directory, { recursive: true });
  const target = join(directory, entry.fileName);
  const temporary = join(directory, `.${entry.fileName}.${randomUUID()}.tmp`);
  const handle = await open(temporary, 'wx');
  try {
    try {
      await handle.writeFile(bytes);
      await handle.sync();
    } finally {
      await handle.close();
    }

    // A hard link makes the complete file visible atomically and fails if the same dataset exists.
    await link(temporary, target);
  } catch (error) {
    if (error.code === 'EEXIST') throw new HttpError(409, '该月份和数据类型已经发布。');
    throw error;
  } finally {
    await unlink(temporary).catch((error) => console.error('无法清理发布临时文件。', error));
  }
}
