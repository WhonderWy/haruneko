import { Runtime } from './PlatformInfo';
import { PlatformInstanceActivator } from './PlatformInstanceActivator';
import NodeWebkitRemoteProcedureCallContract from './nw/RemoteProcedureCallContract';
import ElectronRemoteProcedureCallContract from './electron/RemoteProcedureCallContract';

export interface IRemoteProcedureCallContract {
    LoadMediaContainerFromURL(url: string): Promise<void>;
    ShowItemInFolder(path: string, ...segments: string[]): Promise<void>;
    Output(root: string, command: string, segments: string[]): Promise<number>;
    VerifyFolder(root: string, marker: string): Promise<string>;
    DownloadAllSmart(): Promise<void>;
    GetDownloadSchedule(): Promise<any>;
}

let instance: IRemoteProcedureCallContract;

export function CreateRemoteProcedureCallContract(): IRemoteProcedureCallContract {
    return instance ??= new PlatformInstanceActivator<IRemoteProcedureCallContract>()
        .Configure(Runtime.NodeWebkit, () => new NodeWebkitRemoteProcedureCallContract())
        .Configure(Runtime.Electron, () => new ElectronRemoteProcedureCallContract())
        .Create();
}
