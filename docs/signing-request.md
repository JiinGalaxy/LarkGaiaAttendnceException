# AEOMS 安装包发行签名申请

**收件人**　公司 IT、信息安全团队、Apple 开发者账号持有人

**申请人**　［姓名、部门、公司邮箱］　　**期望时间**　［日期］

我们希望给固德威员工使用的 AEOMS 安装包加上公司可核验的发行签名。请先确认公司是否已有获准使用的 Windows 代码签名服务和 Apple Developer Program 组织账号。已有资源可复用时，请指定签名负责人和审批流程。

| 项目 | 申请内容 |
| --- | --- |
| 软件与用途 | AEOMS 飞书盖亚考勤异常处理工具，用于处理考勤异常、请假、补卡及审批 |
| 分发范围 | 员工使用，计划从 [GitHub Releases](https://github.com/JiinGalaxy/LarkGaiaAttendnceException/releases) 公开下载。请确认公司允许以所选主体对外签名和分发 |
| Windows x64 | 为 `AEOMS-Setup.exe` 申请组织代码签名能力。请提供可供 Microsoft SignTool 调用的证书、签名机使用方式及 RFC 3161 时间戳服务地址 |
| macOS | 为 Apple 芯片和 Intel Mac 申请 Developer ID Application、Developer ID Installer 两种身份，以及向 Apple 提交安装包公证的权限 |
| 安装内容 | 浏览器扩展、本机更新助手、随包 Python 运行环境和桌面入口。用户在 Edge 或 Chrome 分别加载扩展并授权更新助手 |
| 更新范围 | 安装包签名覆盖对应版本的安装文件。浏览器扩展后续更新继续使用项目已有的 CRX 签名和校验机制 |
| 审批与留档 | 每次签名前核对源代码提交号、测试记录和待签文件 SHA-256，签名后记录发布者、时间戳、公证结果和最终文件 SHA-256 |

## 由 IT 在内部工单中补充

请先复制这份模板。填写后的工单和证明材料保存在公司内部系统。

| 所需信息 | 填写处 |
| --- | --- |
| 法定主体全称、注册地址、登记证明及企业官网 | ［按登记材料填写，附内部文件链接］ |
| 授权经办人、公司邮箱、验证电话 | ［姓名、联系方式、授权依据］ |
| Windows 证书服务商、密钥托管方式、签名机、证书指纹及时间戳地址 | ［若使用硬件令牌或云端密钥，请注明签名机上的客户端］ |
| Apple 组织名称、Team ID、Account Holder 和签名 Mac | ［现有团队优先。新组织入会时核对 D-U-N-S 编号和签约授权］ |
| 签名审批人、密钥管理员、到期续签与应急吊销负责人 | ［姓名或岗位、内部流程链接］ |
| 对外分发审批、采购预算及费用归属 | ［批准范围、工单号、成本中心］ |

请由签名负责人在受控设备上保管私钥和账号凭据。工单只需回复证书名称、可用的签名方式及排期，**请勿发送私钥、PFX 密码、令牌 PIN 或 Apple 专用密码**。如仅批准公司内网分发，请告知适用设备和部署策略，暂停公开发布。

申请材料以所选服务商和公司的要求为准。可查阅 [Windows 代码签名证书申请示例](https://docs.digicert.com/zf/certcentral/order-and-manage-certificates/request-certificates/request-a-code-signing-or-ev-code-signing-certificate/request-code-signing-certificate.html)、[Apple 组织入会条件](https://developer.apple.com/programs/enroll/)和 [Developer ID 证书申请要求](https://developer.apple.com/help/account/certificates/create-developer-id-certificates/)。
