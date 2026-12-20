# AEOMS 飞书盖亚考勤异常处理工具

开发者 **yinjinalu** · 非飞书或盖雅官方扩展

AEOMS 是一款浏览器扩展，用于处理 WE-Time 考勤异常、请假、补卡和审批。扩展复用飞书官方登录，不索取密码。接口不可用时，会通过已登录的 WE-Time 标签页核对或补齐。请先确认你的组织允许安装第三方扩展。

## 本次更新（beta 0.5.16）

**[Windows x64 安装包（r2）][windows-setup]** · **[macOS 安装包][mac-setup]**

**[一体化安装](#一体化安装)** · [手动安装用扩展 ZIP][extension-zip] · [手动安装用更新助手 ZIP][updater-zip] · [图文安装说明](#安装与连接) · [设置一键更新](#解压版一键更新)

[windows-setup]: https://github.com/JiinGalaxy/LarkGaiaAttendnceException/releases/download/v0.5.16/AEOMS-Setup.exe
[mac-setup]: https://github.com/JiinGalaxy/LarkGaiaAttendnceException/releases/download/v0.5.16/AEOMS-Setup.pkg
[extension-zip]: https://github.com/JiinGalaxy/LarkGaiaAttendnceException/releases/latest/download/LarkGaiaAttendnceException.zip
[updater-zip]: https://github.com/JiinGalaxy/LarkGaiaAttendnceException/releases/latest/download/AEOMS-local-updater.zip

- Windows 和 macOS 新增一体化安装包，内含扩展、更新助手和运行环境。首次安装无需另装 Python 或查找扩展 ID。
- Windows 修订版（r2）可选择安装目录，并提供 Edge 和 Chrome 的加载入口。扩展版本仍为 0.5.16。若原安装器没有「选择安装位置」这一步，请重新下载安装包。工作台的版本更新只更新扩展文件。

## 安装与连接

Windows 安装向导修订版支持 Microsoft Edge 和 Google Chrome，macOS 安装包使用 Microsoft Edge。**固德威员工无需填写企业代码和飞书应用 ID**，用自己的飞书账号登录即可。

### 一体化安装

**已安装 Windows 版却找不到 AEOMS？** 使用默认目录时，按 Win + R，输入 `%LOCALAPPDATA%\AEOMS\Extension`。如果能看到 `manifest.json`，就可以直接按下表加载。原版安装器若沿用了旧目录，请选择原来加载的文件夹。原版只为 Edge 注册更新助手，Chrome 一键更新需要修订版。

| 浏览器 | 在地址栏打开 | 开启模式后点击 |
| --- | --- | --- |
| Microsoft Edge | `edge://extensions/` | 开启「开发人员模式」→「加载解压缩的扩展」 |
| Google Chrome | `chrome://extensions/` | 开启「开发者模式」→「加载已解压的扩展程序」 |

```mermaid
flowchart TD
  W["Windows 修订版 · 选择安装位置"] --> P["复制路径 · 选择浏览器"]
  P --> E["Edge 扩展管理页"]
  P --> C["Chrome 扩展程序页"]
  M["macOS · 访达显示扩展目录"] --> E
  E --> L["开启开发者模式，加载含 manifest.json 的文件夹"]
  C --> L
  L --> A["看到 AEOMS → 连接设置 → 启用一键更新"]
```

1. **Windows x64** 下载 [AEOMS-Setup.exe][windows-setup]。原版使用默认目录。修订版可选择本机可写的安装位置，例如 `D:\AEOMS`。在最后一页点「复制路径」，再点「打开 Microsoft Edge」或「打开 Google Chrome」。桌面快捷方式需要加载扩展后才能使用。
2. **macOS** 下载 [AEOMS-Setup.pkg][mac-setup]（支持 Apple 芯片和 Intel）。安装后在 Edge 加载访达选中的目录。若访达未打开，按 ⇧⌘G 输入 `~/Library/Application Support/AEOMS/Extension`。已有绑定时沿用原目录。
3. **加载扩展** 按上表打开管理页。在文件夹选择窗口粘贴路径，选中含有 `manifest.json` 的文件夹，例如 `D:\AEOMS\Extension`。如果管理页已有同一目录的 AEOMS，点「重新加载」。如果改了路径，请停用旧扩展后加载新目录。
4. **确认安装** 在浏览器扩展列表找到 AEOMS，打开「连接设置」，点「启用一键更新」并允许连接。两个浏览器都使用时，分别加载同一文件夹并授权。在其中一个浏览器更新后，另一个浏览器需要重新加载扩展。

Windows 修订版已在 GitHub 的 Windows 环境中通过自定义目录安装、重复安装和两个浏览器的助手注册与状态检查。浏览器内手动加载与授权、Intel Mac 安装仍待实机验证。安装包尚未取得系统发行签名，若系统阻止安装，请联系 IT 或使用下方的 ZIP 方式。

### 手动安装 · 第一步　下载并解压

| 你要做什么 | 下载哪个文件 | 下载后怎么做 |
| --- | --- | --- |
| 安装 AEOMS，处理考勤和审批 | [LarkGaiaAttendnceException.zip][extension-zip] | 解压后，按下图在 Edge 中加载扩展。 |
| 点击版本号自动安装新版 | [AEOMS-local-updater.zip][updater-zip] | 手动安装时需单独下载更新助手。先装好扩展，再按[一键更新说明](#解压版一键更新)操作。 |

如果只使用考勤和审批功能，下载第一个文件即可。将**扩展 ZIP** 解压到准备长期保留的文件夹。打开文件夹，确认能直接看到 `manifest.json`。如果里面还有一层同名文件夹，就再打开一层。

![下载和解压示意图，左侧标出插件 ZIP，右侧标出包含 manifest.json 的文件夹](docs/images/install-download.png)

### 第二步　在 Edge 加载扩展

1. 在 Edge 地址栏输入 `edge://extensions`，按回车键。
2. 开启「开发人员模式」，点击「加载解压缩的扩展」。
3. 选中上一步**包含 `manifest.json` 的文件夹**。看到「AEOMS 飞书盖亚考勤异常处理工具」且右侧开关已打开，就安装好了。

![Edge 扩展管理页示意图，先打开左下角的开发人员模式，再点上方的加载解压缩的扩展](docs/images/install-edge.png)

Edge 会从这个文件夹运行扩展。安装后可以删除 ZIP，**请勿移动或删除解压后的文件夹**。

如果找不到按钮，可对照[微软的 Edge 安装指引](https://learn.microsoft.com/zh-cn/microsoft-edge/extensions/getting-started/extension-sideloading)。如果公司策略禁用了开发人员模式，请联系 IT 管理员。

### 第三步　连接 WE-Time

1. 点击浏览器工具栏上的「扩展」拼图图标，选择 AEOMS。若工作台已显示考勤周期和「我的异常」，就可以直接使用。
2. 点击「连接 WE-Time」，按浏览器提示允许访问 `feishu30.gaiaworkforce.com`。如果出现飞书登录页，用自己的账号登录。
3. 登录后，工作台会自动读取考勤记录。看到考勤周期和「我的异常」就表示连接成功。

![AEOMS 首次连接界面，连接 WE-Time 按钮位于考勤异常工作台标题下方](docs/images/install-connect.jpg)

工作台每次打开都会先核对飞书登录状态。升级时会保留你在当前浏览器配置文件中保存的连接设置。换电脑或浏览器配置文件后，如果没有保存过设置，插件会使用固德威的默认值。

### 需要更换连接时

在同一个浏览器配置文件中，从飞书打开所在组织的 WE-Time。当前支持的站点是 `feishu30.gaiaworkforce.com`，页面标题可能显示为 GaiaWorks Mobile。在地址栏找到下表中的两项，打开工作台右上角的「连接设置」，分别填入对应的值。

| 设置项 | WE-Time 地址参数 | 格式示例 |
| --- | --- | --- |
| 企业代码 | `companyCode` | `your-company` |
| 飞书应用 ID | `appid` | `cli_example123` |

只复制参数值。完整链接可能包含临时登录凭证，请勿转发，也不要填写应用密钥。如果找不到这两项，请向组织的飞书或考勤管理员确认。

如果要保留改动，先点「保存设置」。看到「设置已保存」后，点左上角的「返回工作台」，按提示连接 WE-Time。

![连接设置示例，左上角是「返回工作台」按钮，输入框内为示例值](docs/images/install-settings.png)

### 外观与背景动效

右上角的「外观」可切换「蓝光舰桥」「月面终端」和「极简」，切换时会保留当前页面和勾选项。下次打开工作台时会沿用上次的外观。

在「极简」日历里，琥珀色文字标出考勤异常。请假单按状态显示，蓝色表示审核中，绿色表示已通过，灰色表示已撤销或已驳回。点单据标签可以查看详情。

滚动表格时，「蓝光舰桥」的星球和舰船固定在窗口背景中。点右上角的「暂停背景动效」可同时暂停风暴、云带、星光和舰船灯光，点「播放背景动效」即可恢复。切换到「月面终端」时会沿用同一设置。

## 异常处理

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

确认框按日期统计天数，按每笔拟申请时段估算总时长。两天分别迟到 7 分钟和 53 分钟，每笔按半小时向上取整，合计为 **2 天异常，共请调休假 1.5 小时**。实际扣减以 WE-Time 试算为准。「批量请假说明」留空时，一键调休会填写「迟到申请调休」。

核对日期、时段和说明后，点 **「确认提交」**。工作台会再查一次异常和处理单据，跳过已处理或已变化的记录。整批结束后自动刷新列表。点「取消」或按 Esc 可直接关闭，不会提交。

### 手动处理与查看单据

1. 在工作台查看当前考勤周期。工作台优先通过已登录的 WE-Time 会话读取「我的异常」和「我的表单」，并按日期查询相关补卡详情。时段重叠的异常合并，互不重叠的时段分行。「处理单据」列显示对应的请假单、补卡申请和审批状态。请假按起止时间匹配，补卡按日期、打卡时间和方向匹配。
2. 无有效重叠请假单且时段明确时，点「请假」。默认选 A02 调休假，也可选 J01 法定年假。核对拟请假时段和说明后，点「确认提交请假」。工作台通过已登录的 WE-Time 会话试算时数，再优先调用接口提交。提交后自动刷新「我的表单」和「我的异常」。已从官方异常列表移除的记录会从工作台移除，官方仍列出的记录会显示对应请假单。
3. 对审核中的请假单，点「撤销」并在工作台确认。缺少官方编号时，工作台先通过接口查询请假单，再按编号核对归属、假别和起止时间。提交后回查状态，结果待核实时会提示刷新核对。
4. 勾选多条可请假的异常，选择假别，再点「批量提交请假」。工作台逐笔调用接口，收到成功回执后处理下一笔。批次结束时，并行通过接口刷新「我的表单」和「我的异常」。已有重叠请假单的异常会跳过。回执不明确时，批次暂停并核对同假别、同起止时间的官方单据。未处理的异常可重新勾选提交。「停止后续提交」会保留已经提交的单据。

极简外观按周一至周日显示考勤日历。每格顶部显示日期，下方固定显示上班和下班。滚动时，批量请假栏和星期表头固定在顶部。「全选未处理」会勾选本周期内可以请假的异常，整班缺卡只计一次。考勤周期内，有异常且没有审核中或已通过的请假单时，可以点「请假」。工作台会根据明确的异常时段预填起止时间，其他情况由你填写。全天缺卡且班次时间明确时，只在上班格提供整班请假入口，自动带入应上班和下班时间。点请假单可查看该半天的全部记录，审核中和已通过的单据高亮，已撤销和已驳回的单据用暗色显示。极简日历在对应时段已有审核中或已通过的请假单时停用请假和补卡。只有已撤销的请假单时，仍可对符合条件的异常请假或补卡。提交前，工作台会复查最新请假状态。

工作台先显示已读取的异常，随后匹配请假单和补卡记录。接口不可用或列表未读齐时，工作台会尝试从官方页面核对。补卡详情未读齐的日期会保留提示。提交和撤销会在本次读取结束后开放。

单笔和批量请假共用同一提交流程。每笔依次显示「待处理 → 核对信息 → 提交单据 → 提交完成」，重新发起时从「待处理」开始。收到明确回执后会标记「提交完成」。提交前核对失败时，对应单据会显示具体原因。点「刷新核对」会清除本次流程显示，待确认的单据继续在后台回查。

本周期的请假单按实际请假时段统计，跨期且覆盖本周期的单据也计入。请假匹配覆盖本次读取的「我的表单」。WE-Time 默认按提交日期显示约两个月，查找更早提交的跨期请假单时可在官方页面扩大范围。已撤销和已驳回的记录仍显示在对应行内。

同日上下班都缺卡，且两条记录的应打卡时间可用于官方表单时，上班缺卡行会显示按班次拟定的请假时段。可核对时段后从这一行申请，批量提交时也按一天一单处理。计假时数由 WE-Time 核算。时段与有效请假单重叠时，会显示已有单据并停用请假按钮。

迟到和早退按所选假别计算能覆盖原异常的最短时长。A02 调休以 30 分钟为单位，J01 年假以 1 小时为单位。例如迟到 09:00–09:03，选调休时拟填 09:00–09:30，选年假时拟填 09:00–10:00。早退则从应下班时间向前计算。若应打卡时间落在官方 5 分钟刻度之间，拟请假时段向外覆盖原异常。切换假别时，工作台会更新拟请假时段，准备草稿前按该时段复查重复单据。

调休按计划时长生成详细描述。正好 30 分钟填「因交通拥堵」，超过 30 分钟且不足 1 小时填「个人原因有事耽误」，超过 1 小时填「家里有事需要人为处理」。其余调休时长和年假默认填「因为个人原因请假」。单笔和批量的说明都可编辑，输入有内容时优先使用手动说明，最多 200 字。批量输入留空时，每张单据按自己的时长生成说明。

## 打卡异常申请

异常行末的「操作」列中，上班未刷卡、迟到和迟到旷工显示「打卡异常申请 09:00」。下班未刷卡、旷工和旷工早退显示「打卡异常申请 18:00」。同一行若同时匹配上下班两种异常，会显示两个独立入口。

点行内按钮后，可在工作台核对补卡日期、时间和异常原因。原因预设为「其他」，详细说明默认填「漏打卡补卡」，可修改，最多 200 字。点「提交补卡申请」后，工作台核对已有申请，优先通过接口提交，再回查结果并刷新异常列表。已有同一日期和时间的有效补卡申请时，工作台会显示已有单据。提交回执延迟时，工作台会继续查询官方记录。

## 我的审核

打开「我的审核」默认进入「待处理」。切换到「已处理」，可查看 WE-Time 返回的本月个人审批记录，包括姓名、申请类型、申请时间点或时段、描述和我的审批结果。这里的「通过」表示你已同意，后续节点可能仍在审批。点击「刷新已处理」可重新读取本月记录。两张表都一次列出全部记录。

「待处理」优先通过当前 WE-Time 会话查询待办列表和单据详情。请假单显示起止时间，考勤异常单显示补卡时间点。单据列出官方提供的原因和详细描述。接口只有部分数据时，工作台保留已核实的记录，利用后台页面补齐并核对总数。单条审批可直接点行尾的「同意」或「驳回」，核对该单据后确认。批量审批先勾选记录，再点「批量同意」或「批量驳回」。工作台收到成功回执后立即从列表移除这一张，再提交下一张。批次结束后统一刷新官方待办。如果 WE-Time 仍列出已收到回执的单据，工作台会显示同步状态并停用这张单据的勾选。需要填写意见时使用「同意」。WE-Time 若配置了默认意见，则按官方设置提交。

审批进度集中显示在待办表格上方。每张单据依次显示「等待处理 → 核对单据 → 提交结果 → 流程结束」，收到 WE-Time 回执后更新对应进度。点「刷新待办」会清除本次审批进度和结果记录，待确认的审批继续在后台回查。

普通请假、补卡和销假单的「同意」优先走审批接口。补卡或销假待办只从页面读到时，提交前先按单据类型通过接口核对官方工作项。点「批量驳回」时，审批意见默认是「不同意」，可以在确认前修改。确认后，工作台通过接口逐张提交，收到成功回执就移出对应待办，整批结束后统一刷新。工作台按官方工作项编号和单据对应的新旧工作流提交。回执不明时，会按操作查询官方同意或驳回历史，并核对待办。单据内容或工作项发生变化时，需要重新确认。

A02 调休单会核对请假开始前一天和结束后一天。任一日期属于国务院办公厅公布的放假或调休休息日，整行标红并显示相邻假期的日期和名称。插件内置 2025 至 2027 年的放假安排。 [2025 年通知](https://www.gov.cn/zhengce/zhengceku/202411/content_6986383.htm) · [2026 年通知](https://www.gov.cn/zhengce/zhengceku/202511/content_7047091.htm) · [2027 年通知](https://www.gov.cn/zhengce/content/202611/content_7085101.htm)

## 接入与验证

插件通过飞书 SSO 登录，继续使用 WE-Time 管理的会话。计假时数、余额和审批规则由 WE-Time 校验。只有在发出提交请求前确认直连接口不可用时，工作台才会通过官方页面继续填写。提交结果不明时，工作台查询官方单据，避免重复提交。撤销结果以官方记录为准。

从本项目根目录运行 `node --test tests/*.test.mjs`。测试覆盖认证回跳、异常匹配、请假和补卡的提交与回查、撤销定位及逐条审批。

## 更新方式

AEOMS 旁的小版本号显示已安装版本。工作台打开时检查 GitHub，页面保持打开时每小时再查一次。发现新版后，版本号旁会亮起提示。

在 Windows 和 macOS 的 Edge 解压版中，配置好本机更新助手后，点版本号即可下载新版、验证签名、解包替换原目录并重载。未启用一键更新时，点版本号会打开 ZIP 下载。也可以从发行页下载 ZIP，解压覆盖原目录，再到 `edge://extensions` 点「重新加载」。沿用原目录和原浏览器配置文件，可以继续使用已保存的连接设置。[GitHub 发行页](https://github.com/JiinGalaxy/LarkGaiaAttendnceException/releases)

组织管理版可使用同一签名的 CRX 更新。若组织允许自托管，请将 CRX 和更新清单部署到企业 HTTPS 服务器，为 CRX 设置 `Content-Type: application/x-chrome-extension`，并将清单里的 `codebase` 指向该服务器。管理员可通过 Edge 组织策略指定更新清单地址。浏览器已准备好新版且工作台空闲时，点版本号可重新加载扩展。签名版和解压版的扩展 ID 可能不同。更换版本后，若原先用的是自定义连接，请先核对「连接设置」。[Microsoft 自托管指南](https://learn.microsoft.com/en-us/microsoft-edge/extensions/update/auto-update)

版本检查只读取 GitHub 上的公开版本号，不上传飞书登录信息、租户配置或考勤数据。

### 解压版一键更新

已使用一体化安装包的用户请直接看[第 4 步](#4-在工作台启用一键更新)。下面的下载和命令只适用于手动安装。

**[下载更新助手 AEOMS-local-updater.zip][updater-zip]**

如果已能点击版本号自动更新，**无需重复安装**。首次设置时，先按[安装与连接](#安装与连接)加载 AEOMS，再单独下载上面的更新助手。把 `AEOMS-local-updater.zip` 原样保存在「下载」文件夹，下面的命令会自动解压。

手动安装助手时，每台电脑用当前系统账户安装一次，需要 Python 3.9 或更新版本。如果还在使用 beta 0.5.6 或更早版本，请先[下载新版扩展][extension-zip]，解压覆盖原目录，再到 `edge://extensions` 重新加载扩展。

#### 1. 在 Edge 找到「详细信息」

1. 打开平时使用 AEOMS 的 Microsoft Edge。新建标签页，点击顶部地址栏，输入 `edge://extensions`，按回车。也可以点右上角的拼图图标「扩展」，再点「管理扩展」。
2. 在「我的扩展」页面打开左侧的「开发人员模式」。如果已开启，保持原样。
3. 在「搜索已安装的扩展」里输入 `AEOMS`。找到「AEOMS 飞书盖亚考勤异常处理工具」，点这张卡片下方的 **「详细信息」**。

![Edge 操作示意图。左图标出 AEOMS 卡片下方的「详细信息」，右图标出详情页里的「加载位置」和「ID」](docs/images/update-edge-details.png)

#### 2. 复制扩展目录和 ID

在「详细信息」页向下滚动到「来源」，找到「加载位置」和「ID」。把这两项分两行粘贴到 Windows「记事本」或 Mac「备忘录」里，安装时会依次用到。**请复制自己电脑上的值，图中仅为示例。**

| 要记下的内容 | 在哪里复制 | 怎么确认 |
| --- | --- | --- |
| 第一行，扩展目录 | 复制「加载位置」后面的完整文件夹路径。Windows 上常以 `C:\` 或 `D:\` 开头，Mac 上常以 `/Users/` 开头。 | 打开这个文件夹就能看到 `manifest.json`。路径到文件夹名为止，请勿附上文件名，也不要选 ZIP 或更新助手目录。 |
| 第二行，扩展 ID | 只复制「ID」后面的 32 个小写字母，不要带上 `ID` 标签或空格。 | 字母范围是 `a` 到 `p`。如果复制的内容以 `cli_` 开头，那是飞书应用 ID，请回到 Edge 扩展详情页重找。 |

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
4. 看到「粘贴 Edge 显示的 AEOMS 扩展目录」时，粘贴记事本第一行的路径，按回车。
5. 看到「粘贴 32 位扩展 ID」时，粘贴记事本第二行的 ID，按回车。看到「AEOMS 本机更新助手已安装」后，回到工作台，按下文的「在工作台启用一键更新」操作。

```powershell
& {
    $zip = "$HOME\Downloads\AEOMS-local-updater.zip"
    if (-not (Test-Path -LiteralPath $zip -PathType Leaf)) {
        throw "请先下载更新助手，或修改 ZIP 路径。未找到文件 $zip"
    }
    $helper = Join-Path (Split-Path -LiteralPath $zip) "AEOMS-local-updater"
    Expand-Archive -LiteralPath $zip -DestinationPath $helper -Force -ErrorAction Stop
    $extension = (Read-Host "粘贴 Edge 显示的 AEOMS 扩展目录").Trim().Trim('"')
    $extensionId = (Read-Host "粘贴 32 位扩展 ID").Trim()
    py -3 "$helper\tools\aeoms_local_update.py" install --extension-directory $extension --extension-id $extensionId
}
```

扩展目录应位于本机磁盘，并允许当前 Windows 账户写入。遇到以下提示时，可以这样处理。

- **找不到 ZIP**。检查文件名和保存位置，把 `$zip` 改成助手 ZIP 的完整路径。
- **`can't open file ...\tools\aeoms_local_update.py`**。Python 没找到安装脚本。确认已下载更新助手，再运行上面的整段命令。
- **找不到 `py` 命令**。运行 `python --version`。如果显示 Python 3.9 或更高版本，把安装命令最后的 `py -3` 换成 `python`。两个命令都不可用时，请先[安装 Python](https://www.python.org/downloads/windows/)，再重新打开 PowerShell。
- **目录与 Edge 显示的扩展 ID 不一致**。回到同一张 AEOMS 卡片的「详细信息」，重新复制路径和 ID。移动扩展文件夹后 ID 可能会变。

##### macOS 终端

1. 同时按 `⌘ Command + 空格` 打开「聚焦」，输入「终端」或 `Terminal`，按回车。也可以打开「访达」，从菜单栏选「前往」→「实用工具」，双击「终端」。[苹果官方操作说明](https://support.apple.com/zh-cn/guide/terminal/apd5265185d-f365-44cb-8b09-71a064a42125/mac)
2. 看到末尾带 `%` 或 `$` 的提示符后，输入 `python3 --version`，按回车。显示 Python 3.9 或更高版本即可继续。

![Mac 操作示意图。按 Command 和空格键搜索「终端」，粘贴命令后依次输入扩展目录和 ID](docs/images/update-mac-terminal.png)

3. 点击下方代码框右上角的复制按钮，或从第一行的 `(` 复制到最后一行的 `)`。回到「终端」，按 `⌘ Command + V` 粘贴，按回车。**不用切换目录，也不用输入管理员密码。**
4. 看到「粘贴 Edge 显示的 AEOMS 扩展目录」时，粘贴备忘录第一行的完整路径，按回车。路径里有空格也可以直接粘贴，无需加引号。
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
    printf '粘贴 Edge 显示的 AEOMS 扩展目录，然后按回车：'
    IFS= read -r extension || exit 1
    printf '粘贴 32 位扩展 ID，然后按回车：'
    IFS= read -r extension_id || exit 1
    python3 "$helper/tools/aeoms_local_update.py" install --extension-directory "$extension" --extension-id "$extension_id"
)
```

- **找不到更新助手**。在「访达」按 `⌥ Option + ⌘ Command + L` 打开「下载」，检查文件名。若浏览器已自动解压，保留其中含有 `tools` 的 `AEOMS-local-updater` 文件夹即可。
- **找不到 `python3` 或版本过低**。请先[安装 macOS 版 Python](https://www.python.org/downloads/macos/)，重新打开「终端」后再检查版本。
- **目录与 Edge 显示的扩展 ID 不一致**。按第 2 步用「访达」复制完整路径，再核对同一张卡片上的 ID。请勿直接拖入文件夹，终端可能给空格加上额外的反斜杠。

上面的命令适用于 Edge 稳定版。使用 Edge Beta、Dev 或 Canary 时，在 `python3` 那一行的末尾分别加上 ` --channel beta`、` --channel dev` 或 ` --channel canary`，保留最后一行的右括号。

#### 4. 在工作台启用一键更新

1. 终端提示「AEOMS 本机更新助手已安装」后，回到 AEOMS 工作台，点击右上角的「连接设置」。
2. 在页面下方点「启用一键更新」，按浏览器提示允许连接。看到「更新助手已连接」就设置好了。
3. 点击左上角的「返回工作台」。以后有新版时，点击 AEOMS 旁的版本号即可更新。助手只会替换已绑定目录中的扩展文件。

### 维护者发布

**每次更新都要把 README.md 和代码一起提交。** 如果操作步骤或界面有变化，请同步修改对应的说明和配图。

1. 修改 `manifest.json` 的 `version` 和 `version_name`，再更新文首的 `## 本次更新（版本显示名）`。括号中填入完整的 `version_name`，下方用短横线列出本版改动。运行测试后提交。版本不符或缺少更新条目时，打包脚本会在签名前停止。
2. 使用保存在仓库之外的同一把发行签名私钥运行 `python3 tools/package_release.py --signing-key /安全目录/发行签名.pem --output-dir dist --tag v版本号`。
3. 在装有 uv、NSIS 和 Xcode 命令行工具的 Mac 上运行 `python3 tools/build_installers.py`。检查两个安装包和 `SHA256SUMS.txt`。在 GitHub 创建对应版本的 Release，上传 `AEOMS-Setup.exe`、`AEOMS-Setup.pkg`、校验文件、扩展 ZIP、CRX 和 `AEOMS-local-updater.zip`。更新助手 ZIP 应保留 `tools/` 目录及安装脚本、校验模块和打包模块。
4. 每次发布新版，**Release label 选 Latest，保持 Pre-release 未选中**。如果页面只提供 None 和 Pre-release，选 None 并勾选「Set as the latest release」。即使插件的显示版本带有 beta，也按此规则发布。
5. 发布后打开 [Latest](https://github.com/JiinGalaxy/LarkGaiaAttendnceException/releases/latest)，确认跳转到本次标签，并在[最新发行信息](https://api.github.com/repos/JiinGalaxy/LarkGaiaAttendnceException/releases/latest)中核对 `prerelease` 为 `false`。下载附件并核对校验值后，检查 README 文首的版本号以及 `[extension-zip]`、`[updater-zip]` 两个最新版本下载地址，再将 `version.json` 和 `update.xml` 更新到主分支的 `releases/` 目录。请勿把签名私钥、个人登录信息或真实考勤数据提交到 GitHub。
