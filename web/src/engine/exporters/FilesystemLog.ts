import { Observable } from '../Observable';

export type FileEvent = 'OPEN' | 'WRITE' | 'SAVED' | 'RETRY' | 'ERROR';
export type FileEntry = {
    time: number; event: FileEvent; operation: string; path: string; relative: boolean;
    componentBytes: number[]; attempt: number; size?: number; error?: string;
};

// Session only: paths can contain private information. Never write the log
// to the media directory or include it in automatic preference saves.
export class FilesystemLog {
    readonly Changed = new Observable(0);
    private readonly entries: FileEntry[] = [];
    private readonly capacity = 2000;
    private next = 0;

    Add(entry: FileEntry) {
        this.entries[this.next] = entry;
        this.next = (this.next + 1) % this.capacity;
        this.Changed.Value++;
    }

    Recent() {
        return this.entries.slice(this.next).concat(this.entries.slice(0, this.next)).reverse();
    }
}

const encoder = new TextEncoder();

// Each export owns its path context, even when multiple writers run together.
export class OutputTrace {
    readonly path: string;
    private readonly componentBytes: number[];

    constructor(private log: FilesystemLog, readonly root: string, private parts: string[] = []) {
        const separator = /^(?:[a-z]:\\|\\\\)/i.test(root) ? '\\' : '/';
        this.path = root + (root && parts.length && !root.endsWith(separator) ? separator : '') + parts.join(separator);
        this.componentBytes = this.path.split(separator).filter(Boolean).map(part => encoder.encode(part).byteLength);
    }

    Child(name: string) {
        return new OutputTrace(this.log, this.root, [...this.parts, name]);
    }

    Record(event: FileEvent, operation: string, attempt = 1, size?: number, error?: unknown) {
        this.log.Add({ time: Date.now(), event, operation, attempt, size, path: this.path, relative: !this.root,
            componentBytes: this.componentBytes, error: error === undefined ? undefined : String(error) });
    }
}
