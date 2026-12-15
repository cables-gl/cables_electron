import path, { dirname } from "path";
import webpack from "webpack";
import TerserPlugin from "terser-webpack-plugin";
import CopyPlugin from "copy-webpack-plugin";
import { BundleAnalyzerPlugin } from "webpack-bundle-analyzer";
import { fileURLToPath } from "url";
import ModuleScopePlugin from "@k88/module-scope-plugin";
import git from "git-last-commit";

/**
 * @param {Function} cb gets the buildinfo of the last commit in the current working directory
 */
export function getBuildInfo(cb)
{
    const date = new Date();
    git.getLastCommit((err, commit) =>
    {
        const info = {
            "timestamp": date.getTime(),
            "created": date.toISOString()
        };
        if (!err && commit)
        {
            info.git = {
                "branch": commit.branch,
                "commit": commit.hash,
                "date": commit.committedOn,
                "message": commit.subject
            };
            if (commit.tags && commit.tags.length > 0) info.git.tag = commit.tags[0];
        }
        cb(info);
    });
}

export default (isLiveBuild, buildInfo, minify = false, analyze = false, sourceMap = false) =>
{
    const __dirname = dirname(fileURLToPath(import.meta.url));

    const plugins = [
        new webpack.BannerPlugin({
            "entryOnly": true,
            "footer": true,
            "raw": true,
            "banner": "var CABLES = CABLES || { \"ELECTRON\": {}}; CABLES.ELECTRON = CABLES.ELECTRON || {}; CABLES.ELECTRON.build = " + JSON.stringify(buildInfo) + ";"
        }),
        new CopyPlugin({
            "patterns": [
                {
                    "from": path.join(__dirname, "src_client", "renderer.js"),
                    "to": path.join(__dirname, "dist", "public", "js", "buildinfo.json"),
                    "transform": () =>
                    {
                        if (!buildInfo.platform)
                        {
                            buildInfo.platform = {};
                        }
                        if (process.env.BUILD_VERSION)
                        {
                            buildInfo.version = process.env.BUILD_VERSION;
                        }
                        if (process.env.BUILD_OS)
                        {
                            buildInfo.platform.os = process.env.BUILD_OS;
                        }
                        if (process.env.npm_config_npm_version)
                        {
                            buildInfo.platform.npm = process.env.npm_config_npm_version;
                        }
                        if (process.env.npm_package_engines_node)
                        {
                            buildInfo.platform.node = process.env.npm_package_engines_node;
                        }
                        return JSON.stringify(buildInfo);
                    }
                }
            ]
        })
    ];

    if (analyze)
    {
        const analyzeOptions = {
            "analyzerMode": "static",
            "openAnalyzer": false,
            "reportTitle": "cables electron",
            "reportFilename": path.join(__dirname, "dist", "report_electron.html")
        };
        plugins.push(new BundleAnalyzerPlugin(analyzeOptions));
    }

    return {
        "context": __dirname,
        "mode": isLiveBuild ? "production" : "development",
        "devtool": minify ? "source-map" : sourceMap,
        "entry": {
            "iframe.electron.js": [path.join(__dirname, "src_client", "renderer.js")]
        },
        "output": {
            "path": path.join(__dirname, "dist", "public", "js"),
            "filename": "[name]"
        },
        "optimization": {
            "concatenateModules": true,
            "minimizer": [new TerserPlugin({
                "extractComments": false,
                "terserOptions": { "output": { "comments": false } }
            })],
            "minimize": minify,
            "usedExports": true
        },
        "externals": ["CABLES"],
        "resolve": {
            "extensions": [".js"],
            "plugins": [
                new ModuleScopePlugin.default(path.join(__dirname, "src_client/"))
            ]
        },
        "plugins": plugins
    };
};
