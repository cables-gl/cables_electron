import { TalkerAPI } from "cables-shared-client";
import cablesElectron from "./renderer.js";

export { CmdElectron };

class CmdElectron
{

    static get commands()
    {

        return [
            {
                "cmd": "Rebuild op cache",
                "category": "debug",
                "func": CmdElectron.rebuildOpCache,
                "icon": "command"
            },
            {
                "cmd": "Collect assets into patch dir",
                "category": "patch",
                "func": CmdElectron.collectAssets,
                "icon": "file"
            },
            {
                "cmd": "Collect ops into patch dir",
                "category": "ops",
                "func": CmdElectron.collectOps,
                "icon": "op"
            },
            {
                "cmd": "Create/update OGraf in patch dir",
                "category": "patch",
                "func": CmdElectron.exportOgraf,
                "icon": "download"
            },
            {
                "cmd": "Upload patch to cables.gl",
                "category": "patch",
                "func": CmdElectron.uploadPatchToServer,
                "icon": "upload"
            },
            {
                "cmd": "Manage op directories",
                "category": "ops",
                "func": CmdElectron.manageOpDirs,
                "icon": "folder"
            },
            {
                "cmd": "Copy op dir to clipboard",
                "category": "ops",
                "func": CmdElectron.copyOpDirToClipboard,
                "icon": "op"
            },
            {
                "cmd": "Open op directory",
                "category": "ops",
                "func": CmdElectron.openOpDir,
                "icon": "folder"
            },
            {
                "cmd": "Open project directory",
                "category": "patch",
                "func": CmdElectron.openProjectDir,
                "icon": "folder"
            },
            {
                "cmd": "Open os file manager",
                "category": "cables",
                "func": CmdElectron.openFileManager,
                "icon": "folder"
            }
        ];
    }

    static collectAssets()
    {
        const loadingModal = cablesElectron.gui.startModalLoading("Copying assets...");
        let closeTimeout = 2000;
        cablesElectron.editor.api("collectAssets", {}, (_err, r) =>
        {
            if (_err && _err.msg === "CANCELLED")
            {
                cablesElectron.gui.endModalLoading();
                return;
            }
            if (!_err)
            {
                const ops = cablesElectron.gui.corePatch().ops;
                const oldNew = r.data;
                if (oldNew)
                {
                    const assetPorts = [];
                    for (let i = 0; i < ops.length; i++)
                    {
                        for (let j = 0; j < ops[i].portsIn.length; j++)
                        {
                            if (ops[i].portsIn[j].uiAttribs && ops[i].portsIn[j].uiAttribs.display && ops[i].portsIn[j].uiAttribs.display === "file")
                            {
                                assetPorts.push(ops[i].portsIn[j]);
                            }
                        }
                    }
                    const oldNames = Object.keys(oldNew);
                    if (oldNames.length > 0)
                    {
                        oldNames.forEach((srch) =>
                        {
                            const rplc = oldNew[srch];
                            loadingModal.setTask("copied " + srch + " to " + rplc);
                            assetPorts.forEach((assetPort) =>
                            {
                                let v = assetPort.get();
                                if (v && v.startsWith(srch))
                                {
                                    v = rplc + v.substring(srch.length);
                                    assetPort.set(v);
                                }
                            });
                        });
                        cablesElectron.gui.setStateUnsaved();
                    }
                    else
                    {
                        loadingModal.setTask("nothing to copy");
                    }
                }
                else
                {
                    loadingModal.setTask("nothing to copy");
                }
            }
            else
            {
                loadingModal.setTask("failed to copy assets");
                loadingModal.setTask("---");
                loadingModal.setTask(_err.msg || _err);
                closeTimeout = 5000;
            }
            setTimeout(() => { cablesElectron.gui.endModalLoading(); }, closeTimeout);
        });
    }

    static collectOps()
    {
        const loadingModal = cablesElectron.gui.startModalLoading("Copying ops...");
        let closeTimeout = 2000;
        cablesElectron.editor.api("collectOps", { }, (_err, r) =>
        {
            if (_err && _err.msg === "CANCELLED")
            {
                cablesElectron.gui.endModalLoading();
                return;
            }
            if (!_err && r && r.data)
            {
                const oldNames = Object.keys(r.data);
                if (r && oldNames.length > 0)
                {
                    oldNames.forEach((srch) =>
                    {
                        const rplc = r.data[srch];
                        loadingModal.setTask("copied " + srch + " to " + rplc);
                    });
                }
                else
                {
                    loadingModal.setTask("nothing to copy");
                }
                setTimeout(() => { cablesElectron.gui.endModalLoading(); }, closeTimeout);
            }
            else
            {
                loadingModal.setTask("failed to copy ops");
                loadingModal.setTask("---");
                loadingModal.setTask((_err && _err.msg) || _err || "no response");
                closeTimeout = 5000;
                setTimeout(() => { cablesElectron.gui.endModalLoading(); }, closeTimeout);
            }
        });
    }

    static exportOgraf()
    {
        if (!cablesElectron.gui.savedState.isSaved)
        {
            cablesElectron.editor.notify("Save the patch before creating the OGraf");
            return;
        }

        const loadingModal = cablesElectron.gui.startModalLoading("Building OGraf...");
        cablesElectron.editor.api(TalkerAPI.ELECTRON_EXPORT_OGRAF, {}, (_err, r) =>
        {
            if (!_err && r && r.data)
            {
                loadingModal.setTask("saved to " + r.data.url);
                setTimeout(() => { cablesElectron.gui.endModalLoading(); }, 2000);
                return;
            }
            loadingModal.setTask("failed to build OGraf");
            loadingModal.setTask("---");
            loadingModal.setTask((_err && _err.msg) || "no response");
            setTimeout(() => { cablesElectron.gui.endModalLoading(); }, 5000);
        });
    }

    static uploadPatchToServer()
    {
        if (!cablesElectron.gui.savedState.isSaved)
        {
            cablesElectron.editor.notify("Save the patch before uploading it");
            return;
        }

        const loadingModal = cablesElectron.gui.startModalLoading("Uploading patch...");
        cablesElectron.editor.api(TalkerAPI.CMD_ELECTRON_UPLOAD_PATCH, {}, (_err, r) =>
        {
            if (!_err && r && r.data)
            {
                cablesElectron.gui.endModalLoading();
                new cablesElectron.CABLES.UI.ModalDialog({
                    "title": "Patch uploaded",
                    "text": "<a href=\"" + r.data.url + "\" target=\"_blank\">" + r.data.url + "</a>"
                });
                return;
            }

            loadingModal.setTask("failed to upload patch");
            loadingModal.setTask("---");
            if (_err && _err.msg === "LOCAL_OPS")
            {
                loadingModal.setTask("the patch uses local ops, they do not exist on cables.gl:");
                const localOps = _err.data.localOps;
                for (let i = 0; i < localOps.length; i++) loadingModal.setTask(localOps[i]);
            }
            else
            {
                loadingModal.setTask((_err && (_err.data || _err.msg)) || "no response");
            }
            setTimeout(() => { cablesElectron.gui.endModalLoading(); }, 5000);
        });
    }

    static manageOpDirs()
    {
        cablesElectron.openOpDirsTab();
    }

    static openProjectDir()
    {
        cablesElectron.editor.api("openProjectDir", {}, (_err, r) => {});
    }

    static rebuildOpCache()
    {
        const gui = cablesElectron.gui;
        if (gui) gui.jobs().start({ "id": "rebuildOpCache" });

        cablesElectron.editor.api("rebuildOpCache", {}, (_err, r) =>
        {
            gui.jobs().finish("rebuildOpCache");
            cablesElectron.editor.notify("Rebuilt op cache");
        });
    }

    static openFileManager(url = null)
    {
        const data = {};
        if (url) data.url = url;
        cablesElectron.editor.api("openFileManager", data, (_err, r) => {});
    }

    static copyOpDirToClipboard(opId = null)
    {
        const gui = cablesElectron.gui;
        if (gui)
        {
            if (!opId)
            {
                const ops = gui.patchView.getSelectedOps();
                if (!ops.length) return;
                opId = ops[0].opId;
            }
            const modulePath = window.ipcRenderer.sendSync("getOpDir", { "opId": opId });
            if (modulePath)
            {
                navigator.clipboard.writeText(modulePath);
                cablesElectron.editor.notify("Op path copied to clipboard");
            }
        }
    }

    /**
     *
     * @param {String} opName
     */
    static openOpDir(opName = null)
    {
        const gui = cablesElectron.gui;
        if (gui)
        {
            let options = { "opName": opName };
            if (!opName)
            {
                const ops = gui.patchView.getSelectedOps();
                if (!ops.length) return;
                options = {
                    "opName": ops[0].name
                };
            }
            cablesElectron.editor.api("openOpDir", options, (_err, r) => {});
        }
    }
}
