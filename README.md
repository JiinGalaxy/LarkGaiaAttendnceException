# AEOMS 飞书盖亚考勤异常处理工具

开发者 **yinjinalu** · 非飞书或盖雅官方扩展

AEOMS 是一款浏览器扩展，用于处理 WE-Time 考勤异常、请假、补卡和审批。扩展复用飞书官方登录，不索取密码。接口不可用时，会通过已登录的 WE-Time 标签页核对或补齐。请先确认你的组织允许安装第三方扩展。

## 本次更新（beta 0.5.23）

[下载与安装](#安装与连接) · [Windows 安装](#windows-安装) · [macOS 安装](#macos-安装) · [ZIP 备用安装](#zip-备用安装) · [在浏览器中加载扩展](#在浏览器中加载扩展) · [设置一键更新](#4-在工作台启用一键更新)

- 修复「极简」日历漏显示补卡申请的问题。同一时段有审核中的补卡和已撤销的请假单时，可以分别点开两张单据查看详情。
- 列表和日历会同时停用已有有效补卡的时段。该时段不能再补卡或请假，也不会被「全选未处理」和「一键调休」选中。
- 提交异常请假前会重新核对补卡。批量任务会跳过已有有效补卡或补卡记录未读齐的时段，继续处理其他申请。

## 安装与连接

如果公司已部署 AEOMS，请先到浏览器的扩展列表查看，避免重复安装。自行安装时，从下表选择一个下载包。固德威员工可直接用自己的飞书账号登录，无需填写企业代码和飞书应用 ID。

| 安装方式 | 下载 0.5.23 | 更新助手 |
| --- | --- | --- |
| [Windows x64](#windows-安装) | [AEOMS-Setup.exe][windows-setup] | 已包含，支持 Edge 和 Chrome |
| [macOS（Apple 芯片和 Intel）](#macos-安装) | [AEOMS-Setup.pkg][mac-setup] | 已包含，支持 Edge 和 Chrome |
| [ZIP 备用安装（两个系统通用）](#zip-备用安装) | [LarkGaiaAttendnceException.zip][extension-zip] | 可手动更新，按需另装助手 |

[windows-setup]: https://github.com/JiinGalaxy/LarkGaiaAttendnceException/releases/download/v0.5.23/AEOMS-Setup.exe
[history-patch]: https://github.com/JiinGalaxy/LarkGaiaAttendnceException/releases/download/v0.5.17/AEOMS-0.5.17-history-fix.zip
[mac-migrate]: https://github.com/JiinGalaxy/LarkGaiaAttendnceException/releases/download/v0.5.23/AEOMS-Migrate.pkg
[mac-setup]: https://github.com/JiinGalaxy/LarkGaiaAttendnceException/releases/download/v0.5.23/AEOMS-Setup.pkg
[extension-zip]: https://github.com/JiinGalaxy/LarkGaiaAttendnceException/releases/download/v0.5.23/LarkGaiaAttendnceException.zip
[updater-zip]: https://github.com/JiinGalaxy/LarkGaiaAttendnceException/releases/download/v0.5.23/AEOMS-local-updater.zip
[checksums]: https://github.com/JiinGalaxy/LarkGaiaAttendnceException/releases/download/v0.5.23/SHA256SUMS.txt

> [!IMPORTANT]
> Windows 安装包尚未签名，macOS 安装包尚未取得 Apple Developer ID 签名和公证。请从[本项目的发行页](https://github.com/JiinGalaxy/LarkGaiaAttendnceException/releases/tag/v0.5.23)下载，核对文件后再打开。若校验不符、系统报告恶意软件或文件损坏，请停止安装并联系 IT。请勿关闭系统安全防护或绕过公司策略。

<details>
<summary>点击查看如何核对下载文件的 SHA-256</summary>

下载 [0.5.23 校验清单][checksums]。Windows、macOS、迁移工具、扩展 ZIP、CRX 和更新助手共用这份清单。

**Windows**　打开下载文件所在的文件夹，点击地址栏，输入 `powershell` 后按回车。根据下载的文件，运行下面对应的一行。

```powershell
Get-FileHash -Algorithm SHA256 -LiteralPath ".\AEOMS-Setup.exe" | Select-Object -ExpandProperty Hash
Get-FileHash -Algorithm SHA256 -LiteralPath ".\LarkGaiaAttendnceException.zip" | Select-Object -ExpandProperty Hash
```

**macOS**　按 `⌘ Command + 空格`，搜索并打开「终端」。如果文件保存在「下载」文件夹，运行对应的一行。

```sh
shasum -a 256 ~/Downloads/AEOMS-Setup.pkg
shasum -a 256 ~/Downloads/AEOMS-Migrate.pkg
shasum -a 256 ~/Downloads/LarkGaiaAttendnceException.zip
```

将结果中的 64 位字符与校验文件里同名文件前的值逐位比较，字母大小写可以忽略。校验一致说明下载内容与发布文件相符，无法验证发布者身份。

</details>

### 一体化安装

一体化安装包包含更新助手，无需单独安装 Python。下图为操作示意，按钮名称和位置可能随系统版本变化。

#### Windows 安装

1. 下载 [AEOMS-Setup.exe][windows-setup]，按[校验清单][checksums]核对文件后双击打开。如果直接进入安装向导，跳到第 3 步。
2. 如果 [SmartScreen](https://learn.microsoft.com/zh-cn/windows/apps/package-and-deploy/smartscreen-reputation) 提示「Windows 已保护你的电脑」，点「更多信息」。检查应用名是否为 `AEOMS-Setup.exe`。如果系统仅提示应用未被识别，且已确认来源可信、公司允许安装，可点「仍要运行」。没有该按钮时请联系 IT。
3. 选择一个有写入权限的本机目录，例如 `D:\AEOMS`，按向导完成安装。重装时建议沿用原位置。
4. 在「选择浏览器」勾选 Microsoft Edge、Google Chrome 或两者。需要粘贴路径时，勾选「需要手动加载时，将扩展目录复制到剪贴板」，然后点「安装」。
5. 查看向导显示的每个浏览器的处理方式。若提示已检测到公司策略，等待浏览器自动安装。若提示已打开扩展管理页，请按[加载扩展](#在浏览器中加载扩展)的步骤选择 `Extension` 文件夹，例如 `D:\AEOMS\Extension`。两种方式可以同时使用，详见[公司部署说明](#windows-浏览器选择与公司部署)。

![Windows 0.5.23 操作示意图。勾选要打开的浏览器后，根据每个浏览器的提示完成安装](docs/images/windows-browser-choice.svg)

<details>
<summary>查看 SmartScreen 提示和 0.5.17 旧版向导</summary>

![左侧为 SmartScreen 提示，右侧的两个浏览器按钮仅适用于旧版](docs/images/install-windows.png)

</details>

已经关掉安装向导？使用默认位置时，按 `Win + R`，输入 `%LOCALAPPDATA%\AEOMS\Extension` 并按回车。自选位置时，打开安装目录下的 `Extension` 文件夹。能看到 `manifest.json` 就可以直接加载，桌面快捷方式在首次加载后生效。

#### Windows 审批记录补丁

建议直接升级到 0.5.23。如果必须保留 0.5.17，可按下方说明安装旧版补丁。请勿将旧补丁覆盖到新版。

<details>
<summary>仅供 0.5.17 用户使用</summary>

如果「我的审核 → 已处理」出现「无法读取本月审批记录，请稍后刷新」，请按以下步骤更新。补丁修复了请假单缺少详细说明时的读取错误，并让本月记录分批显示。安装后版本号仍是 0.5.17，点击版本号不会自动安装这个补丁。

1. [下载 AEOMS-0.5.17-history-fix.zip][history-patch]。在下载文件夹的地址栏输入 `powershell` 并按回车，运行下方命令。结果应为 `True`，否则请停止安装。

   ```powershell
   (Get-FileHash -Algorithm SHA256 -LiteralPath ".\AEOMS-0.5.17-history-fix.zip").Hash -eq "3cba67ea9844b92708fc19558ea1dbaff20012c6c9c72f78576e5055b720bb83"
   ```

2. 关闭 AEOMS 工作台。按 `Win + R`，输入 `%LOCALAPPDATA%\AEOMS\Extension`，按回车。自选安装位置时，打开所选目录下的 `Extension`。如果用 ZIP 安装，打开浏览器实际加载的文件夹。确认能直接看到 `manifest.json` 和下表中的三个文件。
3. 将这三个原文件复制到扩展目录以外的空文件夹备份。右键点击补丁 ZIP，选择「全部解压缩」。把解压出的三个文件复制到第 2 步的目录，选择「替换目标中的文件」。不要把补丁目录作为新扩展加载。

   | 需要一起替换的文件 | 用途 |
   | --- | --- |
   | `approval-panel.mjs` | 显示审批列表和加载进度 |
   | `approval-read-api.mjs` | 读取本月记录和单据详情 |
   | `approval-read-transport.mjs` | 请求后续分页 |

4. 在 Edge 地址栏输入 `edge://extensions`，或在 Chrome 输入 `chrome://extensions`，找到 AEOMS，点「重新加载」或圆形箭头。两个浏览器共用一个文件夹时，只替换一次文件，在两个浏览器里分别重新加载。
5. 打开「我的审核 → 已处理」，等后台加载完成，再点「刷新已处理」。确认能看到本月记录或本月无记录的提示。

如果需要恢复原版，关闭工作台，用备份的三个文件覆盖补丁，再按第 4 步重新加载。重装同版本 EXE 前也请先恢复原文件，否则安装器会提示同版本目录内容不同。

</details>

#### Mac 旧版迁移

先点工作台左上角的版本号。0.5.20 及更早版本会先在原目录完成升级，再由新版工作台检查位置。若工作台关闭，请从浏览器扩展菜单重新打开。请等请假、补卡和审批操作结束后再迁移。

| 看到的提示 | 怎么做 |
| --- | --- |
| 正在下载新版，或已是最新版本 | 已识别为个人「应用程序」内的实体目录，照常使用。 |
| 首次更新，核对 Mac 加载位置 | 旧助手只知道版本号。点「查看加载位置」，在扩展详情中核对路径，再回到工作台。如果路径是个人文件夹下的 `Applications/AEOMS/Extension` 且为实体目录，点「已在此目录，继续更新」。插件会记住当前扩展的选择。其他位置点「下载迁移工具」。 |
| 迁移到个人「应用程序」 | 助手已确认在旧目录，向导会请求下载迁移工具。下载失败时可重试。 |

![Mac 用户核对加载位置后选择正常更新或迁移](docs/images/macos-migration.svg)

1. 双击 [AEOMS-Migrate.pkg][mac-migrate]。工具使用原有一体化安装包的运行环境，把已校验的扩展和启动器写入个人「应用程序 → AEOMS」，重新绑定更新助手。工具尚未签名和公证，请先核对[校验清单][checksums]，遇到安全提示请参考下方第 2 步。
2. 在浏览器扩展页停用旧版，加载访达选中的 **Extension** 文件夹。路径为 `~/Applications/AEOMS/Extension`。Edge 和 Chrome 需各加载一次。另一个浏览器如果已切换更新助手，直接加载这个新目录即可。
3. 打开工作台，按提示重新认证或授权，核对自定义设置。确认每个浏览器都从新目录正常运行后，再清理原下载文件。点「稍后处理」或只下载工具都不会迁移文件。

没有装过 Mac 一体化版本、运行环境已清理、旧目录已丢失或无法连接更新助手时，请用[完整安装包][mac-setup]。如果之前误选了「已在此目录」，也可以直接运行上面的迁移工具。

#### macOS 安装

1. 下载 [AEOMS-Setup.pkg][mac-setup]，用[校验清单][checksums]核对后双击打开。如果直接进入安装器，跳到第 3 步。
2. 如果 Mac 仅提示无法验证开发者或无法检查软件，点「完成」，随即打开「系统设置 → 隐私与安全性」。向下滚动到「安全性」，找到这份安装包。确认来源可信且公司允许后，点「仍要打开」，按提示验证身份并确认打开。如果没有此选项，请联系 IT。[查看 Apple 图解](https://support.apple.com/zh-cn/102445)
3. 跟随安装器完成安装。电脑上同时装有 Edge 和 Chrome 时，选择要用的浏览器。只装了其中一个时，会直接打开它。
4. 在扩展管理页查看 AEOMS 的「详细信息 → 加载位置」。如果以前加载的是「下载」、资源库或其他目录，先停用旧版。若已经加载 `~/Applications/AEOMS/Extension` 下的实体文件夹，只需点「重新加载」，跳到第 6 步。
5. 按[加载扩展](#在浏览器中加载扩展)的步骤，选择访达高亮显示的 **Extension** 文件夹。也可以在选择窗口按 `⇧⌘G`，粘贴 `~/Applications/AEOMS/Extension` 后按回车。开头的 `~` 代表当前用户的个人文件夹。Edge 和 Chrome 需要分别加载一次。
6. 在访达按 `⇧⌘H` 打开个人文件夹，再进「应用程序 → AEOMS」，双击 **AEOMS.app**。迁移目录会改变解压版扩展的 ID。如果工作台提示「飞书认证」，请重新认证。使用自定义连接或请假规则的用户请核对设置。首次点版本号时，按提示允许连接更新助手。

![在访达按 ⇧⌘H 打开个人文件夹，进入应用程序下的 AEOMS，选择 Extension](docs/images/install-macos-applications.svg)

**什么时候可以清理「下载」？**　在每个使用 AEOMS 的浏览器里，确认「加载位置」指向个人「应用程序」中的 `AEOMS/Extension`，并且能打开新版工作台，再清理原下载文件。安装包不会删除原目录。访达侧边栏的「应用程序」通常打开系统目录 `/Applications`，个人目录是 `~/Applications`。

<details>
<summary>Mac 重装时提示「安装失败」</summary>

在安装器的「窗口 → 安装日志」中选择显示全部日志。只有看到「同版本目录内容不同，已保留原文件」时，才按下面的步骤处理。安装器会保留原目录里的本地修改，即使你已从浏览器移除了扩展。

1. 关闭 AEOMS 工作台。在访达按 `⇧⌘G`，输入 `~/Applications/AEOMS`。
2. 将有冲突的 `Extension` 文件夹移到其他位置备份，保留备份直到确认安装成功。遇到陌生的同名文件或链接，请联系维护者。
3. 重新运行校验过的安装包，再按上方步骤加载扩展。

发行版不包含你之前手动添加的补丁。请保留备份，确认工作台可以正常使用后再处理。

</details>

### ZIP 备用安装

如果只需要考勤和审批功能，且公司允许加载本地扩展，可以直接使用 ZIP，无需运行 EXE 或 PKG。

1. 下载 [LarkGaiaAttendnceException.zip][extension-zip]，按[校验清单][checksums]核对文件。发行页中的 `AEOMS-local-updater.zip` 是更新助手，`Source code (zip)` 是项目源码。
2. Windows 用户右键点击 ZIP，选择「全部解压缩」。Mac 用户双击 ZIP。把解压后的文件夹放到准备长期保留的位置。
3. 打开文件夹，确认能直接看到 `manifest.json`。如果还有一层同名文件夹，就再打开一层。在浏览器中[加载这一层文件夹](#在浏览器中加载扩展)。

![ZIP 安装示意图。左侧标出扩展 ZIP 文件，右侧标出能直接看到 manifest.json 的文件夹](docs/images/install-download.png)

安装后可以删除 ZIP。浏览器会从解压后的文件夹运行扩展，请勿移动或删除它。以后可[手动更新](#更新方式)，也可以[单独安装更新助手](#解压版一键更新)。

### 在浏览器中加载扩展

**安装完却找不到 AEOMS？** 首次使用时，每个浏览器都要手动加载一次。如果安装向导没有打开扩展管理页，请把下表中的地址粘贴到浏览器地址栏，按回车。

| 浏览器 | 扩展管理页 | 先开启 | 再点击 |
| --- | --- | --- | --- |
| [Microsoft Edge](https://learn.microsoft.com/zh-cn/microsoft-edge/extensions/getting-started/extension-sideloading) | `edge://extensions/` | 左侧的「开发人员模式」 | 「加载解压缩的扩展」 |
| [Google Chrome](https://developer.chrome.com/docs/extensions/get-started/tutorial/hello-world?hl=zh-cn) | `chrome://extensions/` | 右上角的「开发者模式」 | 「加载已解压的扩展程序」 |

![左侧为 Edge，右侧为 Chrome。各自先打开开发者模式，再点加载按钮，成功后扩展列表中会出现 AEOMS](docs/images/install-edge.png)

在弹出的窗口选中包含 `manifest.json` 的文件夹，点击「选择文件夹」或「打开」。看到「AEOMS 飞书盖亚考勤异常处理工具」且开关已打开，即可使用。已加载过同一目录时，点「重新加载」。如果更换了安装位置，请先停用旧扩展，再加载新目录。若公司策略禁用了开发者模式，请联系 IT。

用一体化安装包安装后，从浏览器工具栏的「扩展」菜单打开 AEOMS，按[一键更新说明](#4-在工作台启用一键更新)授权。Edge 和 Chrome 可共用同一目录，但要分别加载和授权。在一个浏览器更新后，另一个浏览器需要重新加载扩展。

### 飞书认证

1. 点击浏览器工具栏上的「扩展」拼图图标，选择 AEOMS。若工作台已显示考勤周期和「我的异常」，就可以直接使用。
2. 点工作台中央的「飞书认证」。如果仍在使用 0.5.17，点标题下方的「连接 WE-Time」。
3. 按浏览器提示允许访问 `feishu30.gaiaworkforce.com`。如果出现飞书登录页，用自己的账号登录。认证成功后，工作台会自动收起按钮并读取考勤记录。

![首次登录界面，飞书认证按钮位于工作台中央](docs/images/feishu-auth.jpg)

<details>
<summary>查看 0.5.17 下载包的登录入口</summary>

![0.5.17 下载包中的连接 WE-Time 按钮位于考勤异常工作台标题下方](docs/images/install-connect.jpg)

</details>

工作台每次打开都会先核对飞书登录状态。升级时会保留你在当前浏览器配置文件中保存的连接设置。换电脑或浏览器配置文件后，如果没有保存过设置，插件会使用固德威的默认值。

### 需要更换连接时

在同一个浏览器配置文件中，从飞书打开所在组织的 WE-Time。当前支持的站点是 `feishu30.gaiaworkforce.com`，页面标题可能显示为 GaiaWorks Mobile。在地址栏找到下表中的两项，打开工作台右上角的「连接设置」，分别填入对应的值。

| 设置项 | WE-Time 地址参数 | 格式示例 |
| --- | --- | --- |
| 企业代码 | `companyCode` | `your-company` |
| 飞书应用 ID | `appid` | `cli_example123` |

只复制参数值。完整链接可能包含临时登录凭证，请勿转发，也不要填写应用密钥。如果找不到这两项，请向组织的飞书或考勤管理员确认。

如果要保留改动，先点「保存设置」。看到「设置已保存」后，点左上角的「返回工作台」，按提示完成飞书认证。

![连接设置示例，左上角是「返回工作台」按钮，输入框内为示例值](docs/images/install-settings.png)

### 外观与背景动效

右上角的「外观」可切换「蓝光舰桥」「月面终端」和「极简」，切换时会保留当前页面和勾选项。下次打开工作台时会沿用上次的外观。

在「极简」日历里，琥珀色文字标出考勤异常。请假单和补卡申请分别显示。蓝色表示审核中，绿色表示已通过，灰色表示已撤销或已驳回。点单据标签可以查看详情。

滚动表格时，「蓝光舰桥」的星球和舰船固定在窗口背景中。点右上角的「暂停背景动效」可同时暂停风暴、云带、星光和舰船灯光，点「播放背景动效」即可恢复。切换到「月面终端」时会沿用同一设置。

## 异常处理

### 提前请假

列表里没有异常也能请假。点「异常处理」顶部的 **「提前请假」**，默认填入明天 09:00 至 18:00。使用「极简」日历时，也可以点未来日期旁的 **「请假」**，直接带入当天日期。点「下个月」可继续往后翻，点「回到本期」可恢复之前勾选的异常。

![提前请假示例，列表和日历都可打开同一张申请单](docs/images/future-leave.svg)

选择调休假（A02）或年假（J01），按北京时间填写起止日期和时间。可以选今天稍后的时间，也可以跨天、跨月。时间按 5 分钟选择，调休至少 30 分钟，年假至少 1 小时。请假说明可修改，默认填「因为个人原因请假」。

点「确认提交请假」只会提交这一张。工作台会复查「我的表单」，遇到与审核中或已通过的请假单重叠的时段就停止提交。实际计假时长以 WE-Time 试算为准。点「返回」可取消。

「全选未处理」和「一键调休」只处理考勤异常，不会选中未来日期。

### 调休时长估算

在「异常处理」页面，点击「刷新核对」旁边的 **「调休时长估算」**。每次打开都会读取 WE-Time 的打卡记录和调休单，不会提交申请。

以 12 月 16 日为例，插件从 10 月 16 日算到 12 月 16 日，首尾两天都计入。两个月前没有对应日期时，取当月最后一天。更早的加班不结转。

- 工作日从 18:30 算到最后一次打卡。18:59 不计时，19:00 计 0.5 小时，19:29 仍计 0.5 小时。
- 周六、周日和中国节假日按当天第一次到最后一次打卡的间隔计算，周末调班也按此规则。每天单独向下取整到半小时，不足半小时的部分不跨天累计。
- 从累计加班时长中减去同期已通过的 A02 调休，再减去当月正在审批的 A02 调休。按请假日期统计，已撤销、已驳回的单据不扣。结果低于 0 时，可申请时长显示为 0。
- 如果打卡记录未读齐，或跨统计边界的调休单无法拆分，弹窗会说明原因，避免显示失真的余额。

该数据是根据打卡时间估算，仅供参考，具体时间请和对应的HR进行确认。

### 一键调休

在列表或日历上方，找到「批量提交请假」后面的 **「一键调休」**。右侧的 **「迟到 ≤ 1 小时」** 是筛选条件。点小时数可以更改上限，范围为 0.5～8 小时，每档相差 0.5 小时。

例如，选「2 小时」再点「一键调休」，迟到正好 2 小时的记录会纳入预览，迟到 2 小时 1 分钟的记录会排除。无需手动勾选。这个功能只为本周期内的迟到申请调休假（A02），即使勾选了早退或缺卡，也不会一并提交。

如果拟申请时段与有效请假单重叠，或对应的上班补卡正在审核或已通过，工作台会跳过这条记录。补卡记录还没读齐时，请先点「刷新核对」再试。

确认框按日期统计天数，按每笔拟申请时段估算总时长。两天分别迟到 7 分钟和 53 分钟，每笔按半小时向上取整，合计为 **2 天异常，共请调休假 1.5 小时**。实际扣减以 WE-Time 试算为准。

核对日期、时段和说明后，点 **「确认提交」**。工作台会再查一次异常和处理单据，跳过已处理或已变化的记录。整批结束后自动刷新列表。点「取消」或按 Esc 可直接关闭，不会提交。

#### 设置请假理由

1. 在「一键调休」旁点 **「请假理由设置」**。点 **「＋ 新增规则」**，选择迟到时长上限，填写 1～200 字的理由。已设置的上限不能重复选。
2. 在「试算迟到时长」中输入分钟数，查看会申请多少小时、填哪条理由。试算不会提交请假单。
3. 点「保存设置」后生效。可以直接编辑或删除已有规则，也可以撤销最近一次删除。点「取消」放弃本次修改。规则保存在当前浏览器配置中，同一配置下切换飞书账号会共用这些规则。

![请假理由设置中，迟到 49 分钟匹配 1 小时以内的规则](docs/images/transfer-settings.png)

工作台按实际迟到分钟数，选能覆盖本次迟到的最短时限。例如迟到 **49 分钟**，申请调休 **1 小时**。如果只设了 30 分钟和 1.5 小时两档，就用 1.5 小时的理由。再加一条 1 小时规则后，就用这条新理由。迟到正好 30 分钟时仍用 30 分钟的理由。

「一键调休」的时长上限决定哪些迟到可以申请。理由规则只决定每笔的「详细说明」，WE-Time 的请假原因仍选「其他」。没有匹配规则时，请在确认框中逐笔补填。确认框里的修改只对本次申请生效。「批量请假说明」只用于手动批量请假。

### 手动处理与查看单据

1. 在工作台查看当前考勤周期。工作台优先通过已登录的 WE-Time 会话读取「我的异常」和「我的表单」，并按日期查询相关补卡详情。时段重叠的异常合并，互不重叠的时段分行。「处理单据」列显示对应的请假单、补卡申请和审批状态。请假按起止时间匹配，补卡按日期、打卡时间和方向匹配。
2. 无有效重叠请假单且时段明确时，点「请假」。默认选 A02 调休假，也可选 J01 法定年假。核对拟请假时段和说明后，点「确认提交请假」。工作台通过已登录的 WE-Time 会话试算时数，再优先调用接口提交。提交后自动刷新「我的表单」和「我的异常」。已从官方异常列表移除的记录会从工作台移除，官方仍列出的记录会显示对应请假单。
3. 对审核中的请假单，点「撤销」并在工作台确认。缺少官方编号时，工作台先通过接口查询请假单，再按编号核对归属、假别和起止时间。提交后回查状态，结果待核实时会提示刷新核对。
4. 勾选多条可请假的异常，选择假别，再点「批量提交请假」。工作台逐笔调用接口，收到成功回执后处理下一笔。批次结束时，并行通过接口刷新「我的表单」和「我的异常」。已有重叠请假单的异常会跳过。回执不明确时，批次暂停并核对同假别、同起止时间的官方单据。未处理的异常可重新勾选提交。「停止后续提交」会保留已经提交的单据。

「极简」日历从周一排到周日，每天分上班和下班两格。滚动时，批量请假栏和星期表头固定在顶部。「全选未处理」只勾选本周期内可以请假的异常，整班缺卡只计一次。点「请假」后，工作台会按异常时段预填时间。时段不明确时，可以手动填写。

#### 同一时段有多张单据时

例如，上班补卡仍在审核，原来的调休假已撤销。日历会同时显示蓝色的「审核中补卡 09:00」和灰色的「已撤销请假单」。点任一标签，可查看该时段对应类型的全部记录。列表里点「+」可展开较早的单据。

![上班补卡正在审核时保留已撤销请假单，下班异常仍可单独处理](docs/images/punch-lock.svg)

- 补卡审核中或已通过时，不能对同一时段再次补卡或请假。只有已撤销或已驳回的单据时，刷新核对后可重新处理。
- 上下班分开核对。上午已有补卡，不影响下午独立的早退异常。全天缺卡且班次时间明确时，整班请假会核对两次打卡。任一端已有有效补卡，就不能再申请整班假。
- 若补卡记录未读齐，先点「刷新核对」。提交前工作台会再次核对请假和补卡记录，批量任务会跳过有冲突或无法核实的异常。

工作台先显示已读取的异常，随后匹配请假单和补卡记录。接口不可用或列表未读齐时，工作台会尝试从官方页面核对。补卡详情未读齐的日期会保留提示。提交和撤销会在本次读取结束后开放。

单笔和批量请假共用同一提交流程。每笔依次显示「待处理 → 核对信息 → 提交单据 → 提交完成」，重新发起时从「待处理」开始。收到明确回执后会标记「提交完成」。提交前核对失败时，对应单据会显示具体原因。点「刷新核对」会清除本次流程显示，待确认的单据继续在后台回查。

本周期的请假单按实际请假时段统计，跨期且覆盖本周期的单据也计入。请假匹配覆盖本次读取的「我的表单」。WE-Time 默认按提交日期显示约两个月，查找更早提交的跨期请假单时可在官方页面扩大范围。已撤销和已驳回的记录仍显示在对应行内。

同日上下班都缺卡，且两条记录的应打卡时间可用于官方表单时，上班缺卡行会显示按班次拟定的请假时段。可核对时段后从这一行申请，批量提交时也按一天一单处理。计假时数由 WE-Time 核算。时段与有效请假单重叠时，会显示已有单据并停用请假按钮。

迟到和早退按所选假别计算能覆盖原异常的最短时长。A02 调休以 30 分钟为单位，J01 年假以 1 小时为单位。例如迟到 09:00–09:03，选调休时拟填 09:00–09:30，选年假时拟填 09:00–10:00。早退则从应下班时间向前计算。若应打卡时间落在官方 5 分钟刻度之间，拟请假时段向外覆盖原异常。切换假别时，工作台会更新拟请假时段，准备草稿前按该时段复查重复单据。

针对已有异常手动申请调休时，工作台按计划时长生成详细说明。正好 30 分钟填「因交通拥堵」，超过 30 分钟且不足 1 小时填「个人原因有事耽误」，超过 1 小时填「家里有事需要人为处理」。其余调休时长和年假默认填「因为个人原因请假」。单笔和批量的说明都可编辑，输入有内容时优先使用手动说明，最多 200 字。批量输入留空时，每张单据按自己的时长生成说明。

## 打卡异常申请

异常行末的「操作」列中，上班未刷卡、迟到和迟到旷工显示「打卡异常申请 09:00」。下班未刷卡、旷工和旷工早退显示「打卡异常申请 18:00」。同一行若同时匹配上下班两种异常，会显示两个独立入口。

点行内按钮后，可在工作台核对补卡日期、时间和异常原因。原因预设为「其他」，详细说明默认填「漏打卡补卡」，可修改，最多 200 字。点「提交补卡申请」后，工作台核对已有申请，优先通过接口提交，再回查结果并刷新异常列表。已有同一日期和时间的有效补卡申请时，工作台会显示已有单据。提交回执延迟时，工作台会继续查询官方记录。

## 我的审核

打开「我的审核」默认进入「待处理」，一次列出全部待办。

「已处理」只显示你本月通过或驳回的单据，按你审批的日期统计。上月申请、本月审批的单据也会列出。表格显示姓名、申请类型、申请时间点或时段、描述和你的审批结果。「通过」表示你已同意，后续节点可能仍在审批。

打开「已处理」后，首批记录会先显示，工作台在后台自动加载本月剩余的记录。每批最多读取 10 张通过和 10 张驳回的单据，并补充缺少的补卡时间和说明。所有记录都显示在同一张表里，按审批时间从新到旧排列。

表格上方会显示已加载的张数，读完后显示「本月已处理 X 张」。请假单缺少详细说明时，工作台会查询单据详情。如果仍没有说明，就显示请假原因，两项都没有时显示「—」。

如果 WE-Time 列表接口暂时不可用，工作台会自动重试一次。若仍未读完，已加载的记录会保留，点「刷新已处理」可重新读取本月记录。

「待处理」优先通过当前 WE-Time 会话查询待办列表和单据详情。请假单显示起止时间，考勤异常单显示补卡时间点。单据列出官方提供的原因和详细说明。接口只有部分数据时，工作台保留已核实的记录，利用后台页面补齐并核对总数。单条审批可直接点行尾的「同意」或「驳回」，核对该单据后确认。批量审批先勾选记录，再点「批量同意」或「批量驳回」。工作台收到成功回执后立即从列表移除这一张，再提交下一张。批次结束后统一刷新官方待办。如果 WE-Time 仍列出已收到回执的单据，工作台会显示同步状态并停用这张单据的勾选。需要填写意见时使用「同意」。WE-Time 若配置了默认意见，则按官方设置提交。

审批进度集中显示在待办表格上方。每张单据依次显示「等待处理 → 核对单据 → 提交结果 → 流程结束」，收到 WE-Time 回执后更新对应进度。点「刷新待办」会清除本次审批进度和结果记录，待确认的审批继续在后台回查。

普通请假、补卡和销假单的「同意」优先走审批接口。补卡或销假待办只从页面读到时，提交前先按单据类型通过接口核对官方工作项。点「批量驳回」时，审批意见默认是「不同意」，可以在确认前修改。确认后，工作台通过接口逐张提交，收到成功回执就移出对应待办，整批结束后统一刷新。工作台按官方工作项编号和单据对应的新旧工作流提交。回执不明时，会按操作查询官方同意或驳回历史，并核对待办。单据内容或工作项发生变化时，需要重新确认。

### 识别标记并一键驳回

**红色**提醒你核对 A02 调休单开始前一天和结束后一天。任一日期属于国务院办公厅公布的放假或调休休息日，整行标红并显示相邻假期的日期和名称。插件内置 2025 至 2027 年的放假安排。 [2025 年通知](https://www.gov.cn/zhengce/zhengceku/202411/content_6986383.htm) · [2026 年通知](https://www.gov.cn/zhengce/zhengceku/202511/content_7047091.htm) · [2027 年通知](https://www.gov.cn/zhengce/content/202611/content_7085101.htm)

**橙色**表示 WE-Time 返回的请假详细说明为空。没有读到这个字段时，工作台不会据此标橙。两种情况同时出现时，整行标红，详细说明列用橙色显示「说明为空」。

![待处理中，一张临近假期、一张缺少说明、一张同时符合两项，共三张](docs/images/approval-flags.png)

点 **「一键驳回」** 会打开单独的清单，默认勾选所有标红或标橙的请假单，同一张只列一次。这个清单与表格中手动勾选的单据相互独立，补卡单和销假单不会列入。

核对每张单据的标记，取消勾选要保留的申请。审核意见默认为「不同意」，可修改。点「确认驳回」后，工作台重新核对单据，再逐张驳回并刷新待办。点「返回」不会驳回任何单据。

![一键驳回确认框展示每张请假单的标记、勾选状态和可编辑的审核意见](docs/images/approval-review.png)

## 接入与验证

插件通过飞书 SSO 登录，继续使用 WE-Time 管理的会话。计假时数、余额和审批规则由 WE-Time 校验。只有在发出提交请求前确认直连接口不可用时，工作台才会通过官方页面继续填写。提交结果不明时，工作台查询官方单据，避免重复提交。撤销结果以官方记录为准。

Windows 新向导已通过编译和模拟测试。浏览器实际启动、公司策略下发、Windows 首次加载与授权，以及 Intel Mac 的安装仍待实机验证。

从本项目根目录运行 `node --test tests/*.test.mjs`。测试覆盖认证回跳、异常匹配、请假和补卡的提交与回查、撤销定位及逐条审批。

## 更新方式

AEOMS 旁的小版本号显示已安装版本。工作台打开时检查 GitHub，页面保持打开时每小时再查一次。发现新版后，版本号旁会亮起提示。

Mac 用户如果看到位置核对或迁移提示，按 [Mac 旧版迁移](#mac-旧版迁移)操作。位置核对仅在本机进行，无需提供账号名或上传文件路径。

Windows 和 macOS 用户[授权连接更新助手](#4-在工作台启用一键更新)后，点版本号即可下载新版、验证签名、解压替换原目录并重载。请等当前请假、补卡或审批操作完成后再更新。

也可以从[GitHub 发行页](https://github.com/JiinGalaxy/LarkGaiaAttendnceException/releases)下载扩展 ZIP，解压覆盖原目录，再到当前浏览器的扩展管理页点「重新加载」。沿用原目录和浏览器配置文件，可以保留已保存的连接设置。

组织管理版可使用同一签名的 CRX 更新。若组织允许自托管，请将 CRX 和更新清单部署到企业 HTTPS 服务器，为 CRX 设置 `Content-Type: application/x-chrome-extension`，并将清单里的 `codebase` 指向该服务器。管理员可通过 Edge 组织策略指定更新清单地址。浏览器已准备好新版且工作台空闲时，点版本号可重新加载扩展。签名版和解压版的扩展 ID 可能不同。更换版本后，若原先用的是自定义连接，请先核对「连接设置」。[Microsoft 自托管指南](https://learn.microsoft.com/en-us/microsoft-edge/extensions/update/auto-update)

版本检查只读取 GitHub 上的公开版本号，不上传飞书登录信息、租户配置或考勤数据。

### 解压版一键更新

已使用一体化安装包的用户请直接看[第 4 步](#4-在工作台启用一键更新)。下面的下载和命令只适用于手动安装。

**[下载更新助手 AEOMS-local-updater.zip][updater-zip]**

如果已能点击版本号自动更新，**无需重复安装**。首次设置时，先按[安装与连接](#安装与连接)加载 AEOMS，再单独下载上面的更新助手。把 `AEOMS-local-updater.zip` 原样保存在「下载」文件夹，下面的命令会自动解压。

手动安装助手时，每台电脑用当前系统账户安装一次，需要 Python 3.9 或更新版本。如果还在使用 beta 0.5.6 或更早版本，请先[下载新版扩展](https://github.com/JiinGalaxy/LarkGaiaAttendnceException/releases/latest/download/LarkGaiaAttendnceException.zip)，解压覆盖原目录，再到当前浏览器的扩展管理页重新加载扩展。

#### 1. 在浏览器中找到「详细信息」

**Chrome**　进入 `chrome://extensions/`，打开右上角的「开发者模式」，找到 AEOMS 并点击「详情」。下方配图以 Edge 为例。

**Edge**

1. 打开平时使用 AEOMS 的 Microsoft Edge。新建标签页，点击顶部地址栏，输入 `edge://extensions`，按回车。也可以点右上角的拼图图标「扩展」，再点「管理扩展」。
2. 在「我的扩展」页面打开左侧的「开发人员模式」。如果已开启，保持原样。
3. 在「搜索已安装的扩展」里输入 `AEOMS`。找到「AEOMS 飞书盖亚考勤异常处理工具」，点这张卡片下方的 **「详细信息」**。

![Edge 操作示意图。左图标出 AEOMS 卡片下方的「详细信息」，右图标出详情页里的「加载位置」和「ID」](docs/images/update-edge-details.png)

#### 2. 复制扩展目录和 ID

在「详细信息」页向下滚动到「来源」，找到「加载位置」和「ID」。把这两项分两行粘贴到 Windows「记事本」或 Mac「备忘录」里，安装时会依次用到。**请复制自己电脑上的值，图中仅为示例。**

| 要记下的内容 | 在哪里复制 | 怎么确认 |
| --- | --- | --- |
| 第一行，扩展目录 | 复制「加载位置」后面的完整文件夹路径。Windows 上常以 `C:\` 或 `D:\` 开头，Mac 上常以 `/Users/` 开头。 | 打开这个文件夹就能看到 `manifest.json`。路径到文件夹名为止，请勿附上文件名，也不要选 ZIP 或更新助手目录。 |
| 第二行，扩展 ID | 只复制「ID」后面的 32 个小写字母，不要带上 `ID` 标签或空格。 | 字母范围是 `a` 到 `p`。如果复制的内容以 `cli_` 开头，那是飞书应用 ID，请回到浏览器扩展详情页重找。 |

**Windows 路径显示不全时**，按 `Win + E` 打开文件资源管理器，找到当初加载的扩展文件夹。打开后确认能看到 `manifest.json`，按 `Alt + D` 选中地址栏，再按 `Ctrl + C` 复制完整路径。

**Mac 路径显示不全时**，点程序坞里的「访达」，找到当初加载的扩展文件夹。单击选中这个文件夹，按 `⌥ Option + ⌘ Command + C` 复制完整路径，再按 `⌘ Command + V` 粘贴到备忘录。如果已经打开了这个文件夹，先按 `⌘ Command + ↑` 回到上一级。

![Mac 操作示意图。左图是 Edge 中的「加载位置」和「ID」，右图是在访达中选中扩展文件夹并复制路径](docs/images/update-mac-folder.png)

**找不到 ID 时**，返回「我的扩展」，确认「开发人员模式」已开启，再看 AEOMS 卡片上的「ID」。也可以从详情页地址 `edge://extensions/?id=…` 中复制 `?id=` 后的 32 个字母。[微软关于扩展 ID 的说明](https://learn.microsoft.com/zh-cn/microsoft-edge/extensions/developer-guide/native-messaging)

#### 3. 安装更新助手

只需执行自己电脑对应的步骤。 [Windows PowerShell](#windows-powershell) · [macOS 终端](#macos-终端)

##### Windows PowerShell

1. 按住键盘上带 Windows 徽标的键，再按 `R`。在弹出的「运行」窗口输入 `powershell`，按回车。也可以点「开始」，搜索并打开「Windows PowerShell」。用当前账户打开即可，无需管理员权限。[微软启动说明](https://learn.microsoft.com/zh-cn/powershell/scripting/windows-powershell/starting-windows-powershell?view=powershell-7.6)
2. 看到类似 `PS C:\Users\你的用户名>` 的提示后，输入 `py -3 --version`，按回车。显示 Python 3.9 或更高版本就可以继续。若提示找不到 `py`，请看命令下方的排查说明。

![Windows 操作示意图。按 Win 和 R 打开「运行」，输入 powershell，看到 PS 提示符后再运行安装命令](docs/images/update-powershell.png)

3. 点击下方代码框右上角的复制按钮，或从 `& {` 一直选到最后一行的 `}` 并复制。在 PowerShell 窗口按 `Ctrl + V` 粘贴，按回车。**不用切换目录，命令默认从当前用户的 `Downloads` 文件夹读取助手 ZIP。**
4. 看到「粘贴浏览器显示的 AEOMS 扩展目录」时，粘贴记事本第一行的路径，按回车。
5. 看到「粘贴 32 位扩展 ID」时，粘贴记事本第二行的 ID，按回车。看到「AEOMS 本机更新助手已安装」后，回到工作台，按下文的「在工作台启用一键更新」操作。

```powershell
& {
    $zip = "$HOME\Downloads\AEOMS-local-updater.zip"
    if (-not (Test-Path -LiteralPath $zip -PathType Leaf)) {
        throw "请先下载更新助手，或修改 ZIP 路径。未找到文件 $zip"
    }
    $helper = Join-Path (Split-Path -LiteralPath $zip) "AEOMS-local-updater"
    Expand-Archive -LiteralPath $zip -DestinationPath $helper -Force -ErrorAction Stop
    $extension = (Read-Host "粘贴浏览器显示的 AEOMS 扩展目录").Trim().Trim('"')
    $extensionId = (Read-Host "粘贴 32 位扩展 ID").Trim()
    py -3 "$helper\tools\aeoms_local_update.py" install --extension-directory $extension --extension-id $extensionId
}
```

扩展目录应位于本机磁盘，并允许当前 Windows 账户写入。遇到以下提示时，可以这样处理。

- **找不到 ZIP**。检查文件名和保存位置，把 `$zip` 改成助手 ZIP 的完整路径。
- **`can't open file ...\tools\aeoms_local_update.py`**。Python 没找到安装脚本。确认已下载更新助手，再运行上面的整段命令。
- **找不到 `py` 命令**。运行 `python --version`。如果显示 Python 3.9 或更高版本，把安装命令最后的 `py -3` 换成 `python`。两个命令都不可用时，请先[安装 Python](https://www.python.org/downloads/windows/)，再重新打开 PowerShell。
- **目录与浏览器显示的扩展 ID 不一致**。回到同一张 AEOMS 卡片的「详细信息」，重新复制路径和 ID。移动扩展文件夹后 ID 可能会变。

##### macOS 终端

1. 同时按 `⌘ Command + 空格` 打开「聚焦」，输入「终端」或 `Terminal`，按回车。也可以打开「访达」，从菜单栏选「前往」→「实用工具」，双击「终端」。[苹果官方操作说明](https://support.apple.com/zh-cn/guide/terminal/apd5265185d-f365-44cb-8b09-71a064a42125/mac)
2. 看到末尾带 `%` 或 `$` 的提示符后，输入 `python3 --version`，按回车。显示 Python 3.9 或更高版本即可继续。

![Mac 操作示意图。按 Command 和空格键搜索「终端」，粘贴命令后依次输入扩展目录和 ID](docs/images/update-mac-terminal.png)

3. 点击下方代码框右上角的复制按钮，或从第一行的 `(` 复制到最后一行的 `)`。回到「终端」，按 `⌘ Command + V` 粘贴，按回车。**不用切换目录，也不用输入管理员密码。**
4. 看到「粘贴浏览器显示的 AEOMS 扩展目录」时，粘贴备忘录第一行的完整路径，按回车。路径里有空格也可以直接粘贴，无需加引号。
5. 看到「粘贴 32 位扩展 ID」时，粘贴备忘录第二行的 ID，按回车。看到「AEOMS 本机更新助手已安装」后，回到工作台，按下文的「在工作台启用一键更新」操作。

```sh
(
    zip="$HOME/Downloads/AEOMS-local-updater.zip"
    helper="$HOME/Downloads/AEOMS-local-updater"
    if [ -f "$zip" ]; then
        /usr/bin/unzip -qo "$zip" -d "$helper" || exit 1
    elif [ ! -f "$helper/tools/aeoms_local_update.py" ]; then
        echo "请先把 AEOMS-local-updater.zip 下载到「下载」文件夹。"
        exit 1
    fi
    printf '粘贴浏览器显示的 AEOMS 扩展目录，然后按回车：'
    IFS= read -r extension || exit 1
    printf '粘贴 32 位扩展 ID，然后按回车：'
    IFS= read -r extension_id || exit 1
    python3 "$helper/tools/aeoms_local_update.py" install --extension-directory "$extension" --extension-id "$extension_id"
)
```

- **找不到更新助手**。在「访达」按 `⌥ Option + ⌘ Command + L` 打开「下载」，检查文件名。若浏览器已自动解压，保留其中含有 `tools` 的 `AEOMS-local-updater` 文件夹即可。
- **找不到 `python3` 或版本过低**。请先[安装 macOS 版 Python](https://www.python.org/downloads/macos/)，重新打开「终端」后再检查版本。
- **目录与浏览器显示的扩展 ID 不一致**。按第 2 步用「访达」复制完整路径，再核对同一张卡片上的 ID。请勿直接拖入文件夹，终端可能给空格加上额外的反斜杠。

0.5.23 的独立更新助手会同时注册 Edge 和 Chrome 稳定版。若只为 Edge Beta、Dev 或 Canary 安装，在 `python3` 那一行的末尾分别加上 ` --channel beta`、` --channel dev` 或 ` --channel canary`，保留最后一行的右括号。

#### 4. 在工作台启用一键更新

一体化安装包已包含助手。用 ZIP 手动安装的用户请先完成上面的绑定步骤。

**0.5.19 及以上版本**

1. 点击工作台左上角 AEOMS 旁的版本号。首次使用时，浏览器会请求连接本机应用的权限。后台检查更新不会弹窗。
2. 点击「允许」。有新版时，助手会自动下载、校验并安装，工作台随后重新加载。授权仍然有效时，后续更新无需再次确认权限。
3. 取消授权后不会下载或安装。再次点击版本号即可重试。若提示无法连接助手，请检查是否已安装助手并绑定当前扩展。发现新版时也可点「手动下载 ZIP」。

![一键更新操作示意。点击版本号，在浏览器弹窗中允许与本机应用通信，助手自动升级。](docs/images/update-permission.svg)

如果浏览器在重载时关闭了工作台，从扩展菜单重新打开 AEOMS 即可查看新版号和升级结果。

**0.5.17 和 0.5.18 下载包**

使用旧版一体化安装包时，可以在右上角「连接设置」中点「启用一键更新」并允许连接。点「返回工作台」，再点击版本号升级。如果刚刚允许后提示无法连接助手，先关闭工作台，重新打开后再试。仍无法连接时，运行新版一体化安装包，选择原安装目录。

### Windows 浏览器选择与公司部署

下面是 [Windows 安装](#windows-安装)的两种流程。

在「选择浏览器」勾选 Microsoft Edge、Google Chrome 或两者。需要手动加载时，可以勾选「将扩展目录复制到剪贴板」。点击「安装」后，向导会自动打开检测到的所选浏览器，并为它们分别创建桌面快捷方式。

```mermaid
flowchart TD
    A["勾选 Edge、Chrome 或两者"] --> B["安装并分别检查所选浏览器"]
    B --> C["已检测到公司自动安装策略"]
    B --> D["普通电脑或未配置自动安装"]
    C --> E["浏览器按策略安装并更新"]
    D --> F["自动打开扩展管理页"]
    F --> G["首次加载 Extension 文件夹"]
    E --> H["打开 AEOMS，完成飞书认证"]
    G --> H
```

- **公司已部署**　浏览器负责下载签名的 CRX。看到 AEOMS 已启用即可打开工作台，不要再加载本地文件夹。若扩展没有出现，先确认浏览器策略是否生效，再联系 IT。
- **本地加载**　按[浏览器加载步骤](#在浏览器中加载扩展)选择 `Extension` 文件夹。第一次需要在每个浏览器里各加载一次。更新助手只为这次选择的本地浏览器注册，不会移除原有注册。
- **未检测到浏览器**　如果使用了非标准浏览器安装位置，请按向导显示的地址手动打开扩展管理页。

#### IT 部署前检查

1. 请先确认设备符合 [Edge](https://learn.microsoft.com/en-us/deployedge/microsoft-edge-policies/extensionsettings) 和 [Chrome](https://support.google.com/chrome/a/answer/7532015?hl=en) 对商店外扩展自动安装的管理要求。公司电脑也可能未加入域。向导只读取本机的策略，不会修改浏览器策略或关闭安全防护。
2. 在测试组中，将[配置示例](docs/windows-extension-settings.json)里的 AEOMS 条目合并到目标浏览器的 `ExtensionSettings`，保留其他扩展规则。示例用 `normal_installed` 自动安装，用户可以停用。浏览器策略本身决定分发范围，安装向导中的勾选只控制本机操作。
3. 检查 `edge://policy` 或 `chrome://policy`。确保策略已生效，能访问[更新清单](https://raw.githubusercontent.com/JiinGalaxy/LarkGaiaAttendnceException/main/releases/update.xml)及其中的 CRX 地址。向导识别 Windows 注册表中该扩展 ID 和项目更新地址相符的 `ExtensionSettings` 条目。只通过云端或其他策略下发时，请先检查扩展是否已启用，以免重复加载。
4. 确认自动安装的 ID 为 `dbaccgmhojkcancefkckagmhpkgemiod`，可以登录工作台。此 ID 来自发行签名，不适用于解压版。0.5.23 的 CRX 已包含审批记录修复，请勿向受管目录复制旧补丁。

### 维护者发布

**每次更新都要把 README.md 和代码一起提交。** 如果操作步骤或界面有变化，请同步修改对应的说明和配图。

1. 修改 `manifest.json` 的 `version` 和 `version_name`，再更新文首的 `## 本次更新（版本显示名）`。括号中填入完整的 `version_name`，下方用短横线列出本版改动。运行测试后提交。版本不符或缺少更新条目时，打包脚本会在签名前停止。
2. 使用保存在仓库之外的同一把发行签名私钥运行 `python3 tools/package_release.py --signing-key /安全目录/发行签名.pem --output-dir dist --tag v版本号`。
3. 本地测试运行 `python3 tools/build_installers.py --unsigned-test`，仅用于测试的 `dist/unsigned-test/` 不得发布。若决定发布未签名安装包，另行运行 `python3 tools/build_installers.py --unsigned-release`，在 `dist/unsigned-release/` 中运行 `shasum -a 256 -c SHA256SUMS.txt`，并在发行说明中注明签名和公证状态。如需正式签名，请改用[双端签名流程](docs/signing.md)。
4. 在对应版本的 GitHub Release 上传本次发行目录中的 `AEOMS-Setup.exe`、`AEOMS-Setup.pkg`、`AEOMS-Migrate.pkg`、校验清单、扩展 ZIP、CRX 和 `AEOMS-local-updater.zip`。更新助手 ZIP 应保留 `tools/` 目录及安装脚本、校验模块和打包模块。**Release label 选 Latest，保持 Pre-release 未选中**。如果页面只提供 None 和 Pre-release，选 None 并勾选「Set as the latest release」。即使插件的显示版本带有 beta，也按此规则发布。
5. 发布后打开 [Latest](https://github.com/JiinGalaxy/LarkGaiaAttendnceException/releases/latest)，确认跳转到本次标签，并在[最新发行信息](https://api.github.com/repos/JiinGalaxy/LarkGaiaAttendnceException/releases/latest)中核对 `prerelease` 为 `false`。下载附件并核对校验值后，检查 README 文首的版本号以及 `[extension-zip]`、`[updater-zip]` 两个最新版本下载地址，再将 `version.json` 和 `update.xml` 更新到主分支的 `releases/` 目录。请勿把签名私钥、个人登录信息或真实考勤数据提交到 GitHub。
