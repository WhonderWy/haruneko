import { Status, type DownloadTask } from '../../../engine/DownloadTask';

function counts() {
    return { queued: 0, paused: 0, downloading: 0, processing: 0, completed: 0, failed: 0 };
}

export class QueueGroup {
    readonly jobs: DownloadTask[] = [];
    readonly counts = $state(counts());
    readonly completed = $derived.by(() => this.counts.completed
        ? this.jobs.filter(job => job.Status.Value === Status.Completed) : []);
    constructor(readonly key: string) {}
}

// The status tile and popup share one status subscription per task. Only a
// membership/order change needs a new grouping; progress never touches it.
export class DownloadQueue {
    groups = $state.raw<QueueGroup[]>([]);
    total = $state(0);
    counts = $state.raw(counts());
    active = $state.raw<DownloadTask[]>([]);
    readonly current = $derived(this.active[0]);
    readonly completed = $derived(this.groups.filter(group => group.counts.completed));
    readonly session = $derived(this.completed.flatMap(group => group.completed)
        .filter(job => !job.Restored && job.CompletedAt !== undefined).sort((a, b) => b.CompletedAt - a.CompletedAt));
    waiting = $state(0);
    private readonly running = new Set<DownloadTask>();
    private readonly tracked = new Map<DownloadTask, { status: Status; group: QueueGroup }>();
    private readonly queue = HakuNeko.DownloadManager.Queue;

    constructor() {
        this.queue.Subscribe(this.Rebuild);
        this.Rebuild(this.queue.Value);
    }

    private Rebuild = (jobs: DownloadTask[]) => {
        const groups = new Map<string, QueueGroup>();
        const totals = counts();
        const removed = new Set(this.tracked.keys());
        this.running.clear();
        for (const job of jobs) {
            const series = job.Media.Parent;
            const key = `${series.Parent.Identifier}::${series.Identifier}`;
            let group = groups.get(key);
            if (!group) {
                group = new QueueGroup(key);
                groups.set(key, group);
            }
            group.jobs.push(job);
            const status = job.Status.Value;
            group.counts[status]++;
            totals[status]++;
            if (status === Status.Downloading || status === Status.Processing) this.running.add(job);
            if (!removed.delete(job)) {
                job.Status.Subscribe(this.Update);
                job.WaitingToSave.Subscribe(this.UpdateWaiting);
            }
            this.tracked.set(job, { status, group });
        }
        for (const job of removed) {
            job.Status.Unsubscribe(this.Update);
            job.WaitingToSave.Unsubscribe(this.UpdateWaiting);
            this.tracked.delete(job);
        }
        this.total = jobs.length;
        this.counts = totals;
        this.groups = [...groups.values()];
        this.active = [...this.running];
        this.UpdateWaiting();
    };

    private UpdateWaiting = () => {
        this.waiting = [...this.running].filter(task => task.WaitingToSave.Value).length;
    };

    private Update = (status: Status, job: DownloadTask) => {
        const entry = this.tracked.get(job);
        if (!entry || status === entry.status) return;
        const totals = { ...this.counts };
        totals[entry.status]--;
        totals[status]++;
        this.counts = totals;
        entry.group.counts[entry.status]--;
        entry.group.counts[status]++;
        entry.status = status;
        if (status === Status.Downloading || status === Status.Processing) this.running.add(job);
        else this.running.delete(job);
        this.active = [...this.running];
        this.UpdateWaiting();
    };

    Destroy() {
        this.queue.Unsubscribe(this.Rebuild);
        for (const job of this.tracked.keys()) {
            job.Status.Unsubscribe(this.Update);
            job.WaitingToSave.Unsubscribe(this.UpdateWaiting);
        }
    }
}
