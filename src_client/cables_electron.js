import { Logger, TalkerAPI } from "cables-shared-client";
import ElectronEditor from "./electron_editor.js";
import { CmdElectron } from "./cmd_electron.js";
import { CmdElectronOverridesPatch } from "./cmd_electron_overrides_patch.js";

/**
 * frontend class for cablesElectron
 * initializes the ui, starts the editor and adds functions custom to this platform
 */
export default class CablesElectron
{
    constructor()
    {
        this._logger = new Logger("electron");
        this._electron = window.nodeRequire("electron");

        window.ipcRenderer = this._electron.ipcRenderer; // needed to have ipcRenderer in electron_editor.js
        this._settings = this._electron.ipcRenderer.sendSync("platformSettings") || {};
        this._usersettings = this._settings.userSettings;
        delete this._settings.userSettings;
        this._config = this._electron.ipcRenderer.sendSync("cablesConfig") || {};
        this.editorIframe = null;

        this._startUpLogItems = this._electron.ipcRenderer.sendSync("getStartupLog") || [];

        if (!this._config.isPackaged) window.ELECTRON_DISABLE_SECURITY_WARNINGS = true;

        this._loadedModules = {};
    }

    /**
     * the `gui` object of the current editor, if initialized
     *
     * @type {Gui|null}
     */
    get gui()
    {
        return this.editorWindow ? this.editorWindow.gui : null;
    }

    /**
     * the current editor window, if initialized
     *
     * @type {{}|null}
     */
    get editorWindow()
    {
        return this.editorIframe.contentWindow;
    }

    /**
     * the CABLES core instance of the current editor window, if initialized
     *
     * @type {{}|null}
     */
    get CABLES()
    {
        return this.editorWindow ? this.editorWindow.CABLES : null;
    }

    /**
     *
     * @type {Logger}
     */
    get _log()
    {
        CABLES.UI = this.CABLES.UI;
        return this._logger;
    }

    /**
     * initialize the editor, wait for core and ui to be ready, add
     * custom functionality
     */
    init()
    {
        this.editorIframe = document.getElementById("editorIframe");
        let src = this._config.uiIndexHtml + window.location.search;
        if (window.location.hash)
        {
            src += window.location.hash;
        }
        this.editorIframe.src = src;
        this.editorIframe.onload = () =>
        {
            if (this.editorWindow)
            {
                this.editorWindow.electronStartupUi = (cb) =>
                {
                    this._logStartup("loading", this._settings.patchFile);
                    this._incrementStartup();
                    this._logStartup("checking/installing op dependencies...");
                    this._electron.ipcRenderer.invoke("talkerMessage", "installProjectDependencies").then((npmResult) =>
                    {
                        this.editorWindow.CABLESUILOADER.cfg.patchConfig.onError = (...args) =>
                        {
                            // npm runtime error...
                            if (args && args[0] === "core_patch" && args[2] && args[2].message && args[2].message.includes("was compiled against a different Node.js version"))
                            {
                                const dirParts = args[2].message.split("/");
                                const opNameIndex = dirParts.findIndex((part) => { return part.startsWith("Ops."); });
                                const opName = dirParts[opNameIndex];
                                const packageName = dirParts[opNameIndex + 2];
                                const onClick = "CABLES.CMD.ELECTRON.openOpDir('" + opName + "');";

                                const msg = "try running this <a onclick=\"" + onClick + "\" > in the op dir</a>:";
                                this._log.error(msg);
                                this._log.error("`npm --prefix ./ install " + packageName + "`");
                                this._log.error("`npx \"@electron/rebuild\" -v " + process.versions.electron);
                            }
                        };
                        cb();
                        if (this.gui) this._registerCommands();

                        if (npmResult.error && npmResult.data && npmResult.msg !== "UNSAVED_PROJECT")
                        {
                            npmResult.data.forEach((msg) =>
                            {
                                const opName = msg.opName ? " for " + msg.opName : "";
                                this._log.error("failed dependency" + opName + ": " + msg.stderr);
                            });
                        }
                        else if (npmResult.msg !== "EMPTY" && npmResult.msg !== "UNSAVED_PROJECT")
                        {
                            npmResult.data.forEach((result) =>
                            {
                                const npmText = result.stderr || result.stdout;
                                this._logStartup(result.opName + ": " + npmText);
                            });
                        }

                        if (this.gui && this._settings.maximizeRenderer)
                        {
                            const gui = this.gui;
                            if (gui.finishedLoading())
                            {
                                gui.cycleCanvasSize(gui.canvasManager.CANVASMODE_MAXIMIZED);
                            }
                            else
                            {
                                gui.on("uiloaded", () =>
                                {
                                    gui.cycleCanvasSize(gui.canvasManager.CANVASMODE_MAXIMIZED);
                                });
                            }
                        }

                        if (this.gui)
                        {
                            const gui = this.gui;
                            if (gui.finishedLoading())
                            {
                                const opProblems = this._electron.ipcRenderer.sendSync("getOpProblems") || [];
                                opProblems.forEach((problem) => { this._showOpProblem(problem); });
                            }
                            else
                            {
                                gui.on("uiloaded", () =>
                                {
                                    const opProblems = this._electron.ipcRenderer.sendSync("getOpProblems") || [];
                                    opProblems.forEach((problem) => { this._showOpProblem(problem); });
                                });
                            }
                        }
                    });
                };
                if (this._settings.uiLoadStart) this.editorWindow.CABLESUILOADER.uiLoadStart -= this._settings.uiLoadStart;
                this._startUpLogItems.forEach((logEntry) =>
                {
                    this._logStartup(logEntry.title);
                });
                if (this.editorWindow.loadjs)
                {
                    this.editorWindow.loadjs.ready("cablesuinew", this._uiReady.bind(this));
                }
            }
        };

        this._electron.ipcRenderer.on("opProblem", (_event, problem) =>
        {
            if (this.gui && this.gui.finishedLoading()) this._showOpProblem(problem);
        });

        this._electron.ipcRenderer.on("uiBuildStarted", () =>
        {
            if (this.gui && this.gui.restriction) this.gui.restriction.setMessage("cablesbuild", "Waiting while building ui...");
        });

        window.addEventListener("message", (event) =>
        {
            if (event.data && event.data.type === "hashchange")
            {
                window.location.hash = event.data.data;
            }
        }, false);

        window.addEventListener("hashchange", () =>
        {
            if (this.editorWindow)
            {
                this.editorWindow.postMessage({ "type": "hashchange", "data": window.location.hash }, "*");
            }
        }, false);

        this.editor = new ElectronEditor({
            "config": {
                ...this._settings,
                "isTrustedPatch": true,
                "platformClass": "PlatformElectron",
                "urlCables": "cables://",
                "urlSandbox": "cables://",
                "communityUrl": this._config.communityUrl,
                "communitySandboxUrl": this._config.communitySandboxUrl,
                "user": this._settings.currentUser,
                "usersettings": { "settings": this._usersettings },
                "isDevEnv": !this._config.isPackaged,
                "env": this._config.env,
                "patchId": this._settings.patchId,
                "patchVersion": "",
                "socketcluster": {},
                "remoteClient": false,
                "buildInfo": this._settings.buildInfo,
                "patchConfig": {
                    "allowEdit": true,
                    "prefixAssetPath": this._settings.currentPatchDir,
                    "assetPath": this._settings.paths.assetPath,
                    "paths": this._settings.paths
                }
            }
        });
    }

    openOpDirsTab()
    {
        if (this.CABLES) this.CABLES.platform.openOpDirsTab();
    }

    _uiReady()
    {
        if (this.CABLES)
        {
            if (this.CABLES.Op)
            {
                const cablesElectron = this;
                this.CABLES.Op.prototype.require = function (moduleName)
                {
                    return cablesElectron._opRequire(moduleName, this, cablesElectron);
                };
            }

            this.CABLES.UI.DEFAULTOPNAMES.defaultOpFallback = this.CABLES.UI.DEFAULTOPNAMES.HttpRequest;
        }

        this.editorWindow.addEventListener("dragenter", (event) =>
        {
            if (!event.dataTransfer || !event.dataTransfer.types.includes("Files")) return;
            if (this.CABLES && this.CABLES.fileUploader) this.CABLES.fileUploader.bindUploadDragNDrop();
        }, true);
    }

    _registerCommands()
    {
        this.editorWindow.CABLES.CMD.ELECTRON = CmdElectron;
        CmdElectron.commands.forEach((command) =>
        {
            this.gui.cmdPalette.addCommand(command.category, command.cmd, command.func, command.icon);
        });
        // this.CABLES.CMD.commands = this.CABLES.CMD.commands.concat(CmdElectron.commands);
        this._extendStatic(this.editorWindow.CABLES.CMD.PATCH, CmdElectronOverridesPatch);
    }

    _opRequire(moduleName, op, thisClass)
    {
        if (op) op.setUiError("oprequire", null);
        if (moduleName === "electron") return thisClass._electron;
        if (this._loadedModules[moduleName]) return this._loadedModules[moduleName];

        let modulePath = null;
        let moduleFile = null;

        try
        {
            // load module by directory name
            modulePath = window.ipcRenderer.sendSync("getOpModuleDir", { "opName": op.objName, "opId": op.opId, "moduleName": moduleName });
            this._loadedModules[moduleName] = window.nodeRequire(modulePath);
            return this._loadedModules[moduleName];
        }
        catch (ePath)
        {
            try
            {
                // load module by resolved filename from package.json
                moduleFile = window.ipcRenderer.sendSync("getOpModuleLocation", { "opName": op.objName, "opId": op.opId, "moduleName": moduleName });
                this._loadedModules[moduleName] = window.nodeRequire(moduleFile);
                return this._loadedModules[moduleName];
            }
            catch (eFile)
            {
                try
                {
                    // load module by module name
                    this._loadedModules[moduleName] = window.nodeRequire(moduleName);
                    return this._loadedModules[moduleName];
                }
                catch (eName)
                {
                    try
                    {
                        moduleFile = window.ipcRenderer.sendSync("getOpModuleLocation", { "opName": op.objName || op.name, "opId": op.opId, "moduleName": moduleName });
                        // import-sync uses node's vm module, which electron does not support in the renderer, only load it when needed
                        const importSync = window.nodeRequire("import-sync");
                        this._loadedModules[moduleName] = importSync(moduleFile);
                        return this._loadedModules[moduleName];
                    }
                    catch (eImport)
                    {
                        let errorMessage = "failed to load node module: " + moduleName + "\n\n";
                        if (op) op.setUiError("oprequire", errorMessage);
                        this._log.error(errorMessage, modulePath, moduleFile);
                        return { };
                    }
                }
            }
        }
    }

    _showOpProblem(problem)
    {
        if (!problem || !this.editor) return;
        this.editor.editor(TalkerAPI.CMD_UI_LOG_ERROR, { "level": "warn", "message": problem.message });
        this.editor.editor(TalkerAPI.CMD_UI_NOTIFY_ERROR, { "msg": "Duplicate op id:", "text": problem.usedName, "options": { "timeout": 0, "closeable": true } });
    }

    _logStartup(title)
    {
        if (this.editorWindow && this.editorWindow.logStartup) this.editorWindow.logStartup(title);
    }

    _incrementStartup()
    {
        if (this.editorWindow && this.editorWindow.logStartup) this.editorWindow.incrementStartup();
    }

    _extendStatic(base, extend)
    {

        for (const key of Object.getOwnPropertyNames(extend.prototype))
        {
            if (key === "constructor") continue;
            Object.defineProperty(base.prototype, key, Object.getOwnPropertyDescriptor(extend.prototype, key));
        }

        for (const key of Object.getOwnPropertyNames(extend))
        {
            if (["length", "name", "prototype"].includes(key)) continue;
            Object.defineProperty(base, key, Object.getOwnPropertyDescriptor(extend, key));
        }

        return base;
    }
}
