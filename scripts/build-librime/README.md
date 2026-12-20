# librime Runtime Build (CDN Artifact)

此目录负责为 SteamOS (`linux-x86_64`) 构建自包含的 `librime.so` 运行时压缩包（私有依赖静态链接或通过 `RPATH=$ORIGIN` 随包隔离，不依赖易变的系统非 glibc 共享库）。

构建产物上传至 CDN，并以 SHA-256 登记在 `config/runtime-manifest.json` 中；**不进入 Decky 插件安装 ZIP**。
