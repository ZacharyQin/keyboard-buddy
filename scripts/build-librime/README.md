# librime Runtime Build (CDN Artifact, AlmaLinux 8 / GLIBC <= 2.28 Baseline)

此目录负责为 SteamOS 及跨发行版 Linux (`linux-x86_64`, `glibc <= 2.28`) 构建自包含的 `librime.so` 运行时压缩包：
- **构建底座**：固定 digest 的 `docker.io/library/almalinux:8@sha256:974135fa35c47f8406ae9f81e8479fe0c372bdd64244a48770848466ceb694ce` + `gcc-toolset-13` + `CMake 3.26`；
- **静态 PIC 自包含链接**：`Boost 1.83.0`、`leveldb`、`marisa-trie`、`OpenCC`、`yaml-cpp` 与 `Lua 5.4` 全部以 `-O2 -march=x86-64 -mtune=generic -fPIC` 静态并入 `librime.so.1.19.0`（`-DENABLE_EXTERNAL_PLUGINS=OFF -DBUILD_MERGED_PLUGINS=ON`），零非系统私有 `.so` 外部依赖；
- **自动 ABI 与容器冒烟门禁**：`build.sh` 自动调用 `verify_abi.py` 校验全部 `.so` 的 `max(GLIBC_*) <= 2.28`，并在全新干净 `almalinux:8` 容器内执行 `smoke_test_almalinux8.py`（`dlopen -> RimeInitialize -> deploy -> RimeSimulateKeySequence("nihao ") -> RimeFinalize`）。

构建产物上传至 CDN，并以 SHA-256、`glibcBaseline`、`glibcMaxRequired` 与 `sourceCommits` 登记在 `config/runtime-manifest.json` 中；**不进入 Decky 插件安装 ZIP**。
