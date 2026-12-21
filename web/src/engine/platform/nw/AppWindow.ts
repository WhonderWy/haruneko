import { Observable, type IObservable } from '../../Observable';
import type { IAppWindow } from '../AppWindow';

export default class implements IAppWindow {

    private nwSplash: NWJS_Helpers.win;
    private readonly nwSplashOptions: NWJS_Helpers.WindowOpenOption = {
        new_instance: true,
        frame: false,
        transparent: true,
        show: false,
        position: 'center',
        width: 416,
        height: 520
    };

    constructor(private readonly nwWindow: NWJS_Helpers.win, private readonly splashURL: string) {
        // NW.js associates close interception with the current document. The
        // background page owns the tray, but navigation resets this listener.
        if (nw.process.env.HARUNEKO_TRAY === '1') nwWindow.on('close', () => nwWindow.hide());

        // TODO: Provisional fullscreen detection needs to be improved ...
        setInterval(this.#DetectMaximized.bind(this), 250);
    }

    private async InitializeSplash(): Promise<void> {
        if(this.nwSplash) {
            return;
        }
        this.nwSplash = await new Promise<NWJS_Helpers.win>((resolve, reject) => {
            nw.Window.open(this.splashURL, this.nwSplashOptions, (popup: NWJS_Helpers.win) => {
                if (!popup) return reject(new Error('Could not open the splash window'));
                popup.on('closed', () => {
                    this.nwSplash = undefined;
                    this.nwWindow.show();
                    this.nwWindow.focus();
                });
                popup.focus();
                resolve(popup);
            });
        });
    }

    public async ShowSplash() {
        await this.InitializeSplash();
        this.nwWindow.hide();
        this.nwSplash.show();
    }

    public async HideSplash() {
        try {
            this.nwSplash?.close(true);
        } finally {
            this.nwWindow.show();
        }
    }

    public get HasControls() {
        return true;
    }

    readonly #maximized = new Observable<boolean, IAppWindow>(false, this);
    public get Maximized(): IObservable<boolean, IAppWindow> {
        return this.#maximized;
    }

    #DetectMaximized() {
        const screen = window.screen as Screen & { availLeft?: number, availTop?: number };
        this.#maximized.Value =
            window.screenX === screen.availLeft
            && window.screenY === screen.availTop
            && window.outerWidth === screen.availWidth
            && window.outerHeight === screen.availHeight;
    }

    public Minimize(): void {
        this.nwWindow.minimize();
    }

    public Maximize(): void {
        this.nwWindow.maximize();
    }

    public Restore(): void {
        this.nwWindow.restore();
    }

    public Close(): void {
        this.nwWindow.close();
    }
}
