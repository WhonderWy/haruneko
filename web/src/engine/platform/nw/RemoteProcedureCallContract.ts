import { GetIPC } from './InterProcessCommunication';
import type { IRemoteProcedureCallContract } from '../RemoteProcedureCallContract';
import { Channels } from '../../../../../app/nw/src/ipc/InterProcessCommunication';

export default class RemoteProcedureCallContract implements IRemoteProcedureCallContract {

    private readonly ipc = GetIPC();

    constructor () {
        this.ipc.On(Channels.RemoteProcedureCallContract.LoadMediaContainerFromURL, this.LoadMediaContainerFromURL.bind(this));
    }

    public async LoadMediaContainerFromURL(url: string): Promise<void> {
        try {
            globalThis.HakuNeko.PastedClipboardURL.Value = new URL(url);
        } catch(error) {
            console.warn(error);
        }
    }

    public async ShowItemInFolder(path: string, ...segments: string[]): Promise<void> {
        if (!await this.ipc.Invoke(Channels.RemoteProcedureCallContract.OpenPath, path, ...segments)) throw new Error('Unable to reveal download');
    }

    public async Output(root: string, command: string, segments: string[]) {
        const free = await this.ipc.Invoke(Channels.RemoteProcedureCallContract.Output, root, command, segments);
        if (!Number.isFinite(free)) throw new Error('Check the desktop folder and post-command settings');
        return free;
    }

    public VerifyFolder(root: string, marker: string) {
        return this.ipc.Invoke(Channels.RemoteProcedureCallContract.VerifyFolder, root, marker);
    }

    public async DownloadAllSmart(): Promise<void> {
        try {
            const hakuNeko = globalThis.HakuNeko;
            if (hakuNeko) {
                await hakuNeko.AutoDownloadScheduler.CheckAndDownload();
            }
        } catch (error) {
            console.error('DownloadAllSmart RPC error:', error);
        }
    }

    public async GetDownloadSchedule(): Promise<any> {
        try {
            const hakuNeko = globalThis.HakuNeko;
            if (hakuNeko) {
                return hakuNeko.DownloadScheduler.getAllScheduled();
            }
            return [];
        } catch (error) {
            console.error('GetDownloadSchedule RPC error:', error);
            return [];
        }
    }
}
