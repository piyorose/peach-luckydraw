import fs from 'node:fs';
import path from 'node:path';

export class JsonStore {
  constructor(filePath) {
    this.filePath = filePath;
    this.dirPath = path.dirname(filePath);
  }

  load() {
    try {
      if (!fs.existsSync(this.filePath)) {
        return null;
      }
      const raw = fs.readFileSync(this.filePath, 'utf8');
      return JSON.parse(raw);
    } catch (err) {
      console.error('[store] Failed to load state:', err.message);
      return null;
    }
  }

  save(data) {
    try {
      fs.mkdirSync(this.dirPath, { recursive: true });
      const tmpPath = `${this.filePath}.tmp`;
      fs.writeFileSync(tmpPath, JSON.stringify(data, null, 2), 'utf8');
      fs.renameSync(tmpPath, this.filePath);
    } catch (err) {
      console.error('[store] Failed to save state:', err.message);
    }
  }
}
