# 在 Edge 中查询百炼免费额度

本机额度助手支持 Windows 版 Microsoft Edge。额度查询使用官方百炼 CLI 的控制台登录。请在 Windows 安装百炼 CLI，并确认登录账号能访问插件正在使用的北京业务空间。额度来自控制台，通常是分钟级更新。

1. 在 `edge://extensions` 找到这个插件并复制扩展 ID。
2. 在百炼 CLI 登录该账号。

   ~~~powershell
   bl auth login --console --config default
   ~~~

3. 在解压后的插件根目录运行注册命令。

   ~~~powershell
   powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\quota-helper\Register-QuotaHelper.ps1 -ExtensionId YOUR_EXTENSION_ID
   ~~~

   将 `YOUR_EXTENSION_ID` 替换为第 1 步复制的 ID。如登录使用了其他 CLI 配置，在注册命令中添加 `-ConsoleProfile YOUR_PROFILE`。使用独立安装的 CLI 且命令不在 PATH 时，可通过 `-BlExecutable` 提供官方 `bl.exe` 的绝对路径。

4. 打开插件设置的「声音克隆」，保存北京业务空间后点击额度查询，并确认浏览器的本地通信授权。

组件由 Edge 按需启动，在当前 Windows 用户下注册。它核对 CLI 控制台账号能访问的业务空间，只查询选中模型的额度。本地配置文件记录扩展 ID、CLI 路径和配置名。设置页获得授权后，声音克隆面板打开且页面可见时，每分钟查询一次所选型号。已经装过额度助手时，可重新运行第 3 步更新本地组件。

## 移除本地组件

在插件根目录运行同一个脚本，附加 `-Uninstall` 并提供注册时使用的扩展 ID。

~~~powershell
powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\quota-helper\Register-QuotaHelper.ps1 -ExtensionId YOUR_EXTENSION_ID -Uninstall
~~~

## 官方文档

- [百炼 CLI 安装与鉴权](https://help.aliyun.com/zh/model-studio/cli/installation)
- [百炼 CLI 用量与配额](https://help.aliyun.com/zh/model-studio/cli/usage-quota)
- [百炼免费额度和更新频率](https://help.aliyun.com/zh/model-studio/new-free-quota)
