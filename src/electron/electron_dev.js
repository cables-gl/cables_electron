import { app, dialog } from "electron";
import { pathToFileURL } from "url";
import path from "path";
import fs from "fs";
import chokidar from "chokidar";
import logger from "../utils/logger.js";
import cables from "../cables.js";

/**
 * only used when running locally
 */
class ElectronDev
{
    #log = logger;
    #electronApp = null;
    #appPath = null;
    #webpackWatching = null;
    #watchers = [];
    #firstBuildDone = false;
    #restartRequested = false;
    #restartDialogOpen = false;
    #reloadTimeout = null;
    #restartTimeout = null;

    /**
     * @param {Object} electronApp
     */
    init(electronApp)
    {
        if (app.isPackaged) return;
        this.#electronApp = electronApp;
        this.#appPath = app.getAppPath();

        this.#watchUi();
        this.#startWebpack().then((compiler) =>
        {
            this.#watchWebpack(compiler);
        }).catch((e) =>
        {
            this.#log.error("failed to start webpack, src_client changes will not be rebuilt", e);
        });
        this.#watchMainProcess();
    }

    /**
     *
     * @returns {Promise<void>}
     */
    async close()
    {
        if (app.isPackaged) return;
        // restart electron when this file exists after quitting
        if (this.#restartRequested) fs.writeFileSync(path.join(this.#appPath, ".restart"), String(Date.now()));
        const closing = this.#watchers.map((watcher) => { return watcher.close(); });
        if (this.#webpackWatching) closing.push(new Promise((resolve) => { this.#webpackWatching.close(resolve); }));
        await Promise.all(closing);
    }

    #sendToWindow(cmd)
    {
        const win = this.#electronApp.editorWindow;
        if (win) win.webContents.send(cmd);
    }

    #reloadSoon()
    {
        clearTimeout(this.#reloadTimeout);
        this.#reloadTimeout = setTimeout(() =>
        {
            if (!this.#electronApp.editorWindow) return;
            this.#log.info("ui changed, reloading electron window");
            this.#electronApp._reloadWindow();
        }, 1000);
    }

    #watchMainProcess()
    {
        const watchOptions = {
            "ignoreInitial": true,
            "ignored": (file) => { return file.includes("/node_modules/") || path.basename(file).startsWith("."); }
        };
        const codeWatcher = chokidar.watch([path.join(this.#appPath, "src"), path.resolve(this.#appPath, "../shared/api")], watchOptions);
        this.#watchers.push(codeWatcher);
        codeWatcher.on("all", (event, file) =>
        {
            if (!file.endsWith(".js")) return;
            this.#log.info("\x1b[33mRegistered changes that require a restart of electron!\x1b[0m", file);
            clearTimeout(this.#restartTimeout);
            this.#restartTimeout = setTimeout(() => { this.#askForRestart(); }, 1000);
        });
    }

    #watchUi()
    {
        const uiDist = cables.getUiDistPath();
        const watchOptions = { "ignoreInitial": true };

        const buildInfoWatcher = chokidar.watch(path.join(uiDist, "buildinfo.json"), watchOptions);
        this.#watchers.push(buildInfoWatcher);
        buildInfoWatcher.on("all", () =>
        {
            this.#sendToWindow("uiBuildStarted");
        });
        const jsDir = path.join(uiDist, "js");
        const cssDir = path.join(uiDist, "css");
        const indexHtml = path.join(uiDist, "index.html");
        const distWatcher = chokidar.watch([jsDir, cssDir, indexHtml], { ...watchOptions, "depth": 0 });
        this.#watchers.push(distWatcher);
        distWatcher.on("all", (event, file) =>
        {
            const dir = path.dirname(file);
            const ext = path.extname(file);
            if (file === indexHtml || (dir === jsDir && ext === ".js") || (dir === cssDir && ext === ".css")) this.#reloadSoon();
        });
    }

    /**
     * webpack and its config are dev dependencies, not available in the packaged app
     *
     * @returns {Promise<Object>} the webpack compiler for src_client
     */
    async #startWebpack()
    {
        const webpack = (await import("webpack")).default;
        const { default: webpackElectronConfig, getBuildInfo } = await import(pathToFileURL(path.join(this.#appPath, "webpack.electron.config.js")).href);

        const config = cables.getConfig();
        const isLiveBuild = config.env === "electron";
        const minify = config.hasOwnProperty("minifyJs") ? config.minifyJs : false;
        const buildInfo = await new Promise((resolve) => { getBuildInfo(resolve); });
        return webpack(webpackElectronConfig(isLiveBuild, buildInfo, minify, false, config.sourceMap));
    }

    /**
     * @param {Object} compiler
     */
    #watchWebpack(compiler)
    {
        compiler.hooks.watchRun.tap("cablesElectronDev", () =>
        {
            if (this.#firstBuildDone) this.#sendToWindow("uiBuildStarted");
        });
        this.#webpackWatching = compiler.watch({ "ignored": /node_modules/ }, (err, stats) =>
        {
            if (err || stats.hasErrors())
            {
                this.#log.error("[webpack] build failed\n" + (err || stats.toString("errors-only")));
                this.#firstBuildDone = true;
                return;
            }
            this.#log.info("[webpack] build done in", stats.endTime - stats.startTime, "ms");
            // the first build happens while the editor is loading, no need to reload
            if (this.#firstBuildDone) this.#reloadSoon();
            this.#firstBuildDone = true;
        });
    }

    #askForRestart()
    {
        if (this.#restartDialogOpen) return;
        this.#restartDialogOpen = true;
        dialog.showMessageBox(this.#electronApp.editorWindow, {
            "type": "question",
            "buttons": ["Restart", "Later"],
            "title": "Electron code changed",
            "message": "Electron code changed, restart now to use the changes?",
            "defaultId": 0,
            "cancelId": 1
        }).then((result) =>
        {
            this.#restartDialogOpen = false;
            if (result.response !== 0) return;
            if (this.#electronApp.isDocumentEdited() && !this.#electronApp._unsavedContentDialog()) return;
            this.#restartRequested = true;
            app.quit();
        });
    }
}

export default new ElectronDev();
