# AEOMS 安装包签名与发布验收

**0.5.21 的签名状态**　扩展 CRX 沿用原有签名。Windows EXE 和 macOS PKG 均未做发行签名，PKG 未经 Apple 公证。未签名发行包用 `--unsigned-release` 单独构建，操作见[维护者发布](../README.md#维护者发布)。`--unsigned-test` 生成的文件仅供本地测试。

以下流程供将来申请证书后使用。目前签名流程仅用模拟证书信息和模拟服务回执做过测试。

以个人名义发行时，先核实能否用本人姓名分发这款工具。以公司名义发行时，把[签名申请模板](signing-request.md)复制到内部工单，确认发行主体、签名机和分发范围。证件、申请回执和签名凭据请留在受控环境中，勿上传到仓库。

## 个人开发者申请

**macOS**　在中国大陆，个人可以用 [Apple Developer App](https://developer.apple.com/cn/help/account/membership/enrolling-in-the-app/) 完成身份验证和注册。[Apple Developer Program](https://developer.apple.com/cn/programs/enroll/) 年费为 99 美元，实际支付以当地结算页为准。会员生效后，在签名 Mac 上按下文第 1 节申请 Developer ID Application 和 Developer ID Installer。打包时，两张证书都要有对应的私钥，且属于同一个团队。只有 Apple Development 时，请先完成这两项申请。

**Windows**　以 SSL.com 为例，[个人代码签名证书（IV）](https://www.ssl.com/products/software-integrity/code-signing/iv/)一年期标价 129 美元。签名密钥还需要合规的硬件或云端托管。按 [eSigner 个人代码签名价目表](https://www.ssl.com/guide/esigner-pricing/)的最低年付档计算，托管费 180 美元，每年含 240 次签名。两项合计 309 美元，税费、优惠及可购买地区以服务商确认为准。

付款前，先向服务商确认申请人所在地区和证件能否通过[个人身份核验](https://www.ssl.com/how-to/validation-process-for-document-signing-code-signing-and-ev-code-signing-certificates/)，以及所选套餐能否通过 [eSigner CKA](https://www.ssl.com/how-to/getting-started-with-your-code-signing-certificate-installation-configuration-and-your-first-signing-operation/) 在 Windows 当前用户的证书库中调用 SignTool。拿到证书后，用第 1 节命令检查，再用测试文件验证签名、时间戳和验签。

个人开发者也可以核对 [Microsoft Artifact Signing 的地区条件](https://learn.microsoft.com/en-us/azure/artifact-signing/quickstart)。其个人公开信任服务目前仅向美国和加拿大的开发者开放。[SignPath Foundation 的免费方案](https://signpath.org/terms)需满足开源许可和项目审核条件，仅公开仓库无法获得资格。

签名验证的是安装包发布者和文件完整性。Edge 和 Chrome 是否能自动安装扩展，还取决于浏览器的分发渠道和管理策略。

## 1. 申请与准备

**Windows**　请 IT 确认组织代码签名证书能通过 Windows 当前用户的 `My` 证书存储区调用私钥，按服务商要求安装硬件令牌或云签名客户端。脚本按证书指纹选定签名身份。若公司只提供专用云签名 API，需要先接入对应的签名工具。参考[密钥托管选项示例](https://docs.digicert.com/zf/certcentral/order-and-manage-certificates/purchase-and-manage-certificate-subscriptions/add-a-code-signing-certificate-subscription.html)。

**macOS**　请个人或组织账号的 Account Holder 在[开发者后台](https://developer.apple.com/help/account/certificates/create-developer-id-certificates/)申请 Developer ID Application 和 Developer ID Installer。在签名 Mac 上打开「钥匙串访问」的「证书助理」，选择「从证书颁发机构请求证书」，填写申请邮箱和名称，存到磁盘。按[Apple 的 CSR 步骤](https://developer.apple.com/help/account/certificates/create-a-certificate-signing-request/)分别创建请求并提交，将签发的证书导回生成请求的钥匙串。私钥留在签名机。

在 Mac 上核对同一团队的两种有效身份，按提示把公证凭据存入钥匙串。`AEOMS-notary` 是本机配置名。公证会把安装包发送给 Apple，请先取得公司授权。

```sh
security find-identity -v -p basic
xcrun notarytool store-credentials AEOMS-notary
```

Windows 签名机需要 Windows SDK 的 SignTool 和 Python 3.9 以上版本。在 Developer PowerShell 中确认工具与证书可见，检查证书主体和到期日。

```powershell
Get-Command signtool.exe
Get-ChildItem Cert:\CurrentUser\My -CodeSigningCert |
    Where-Object HasPrivateKey |
    Select-Object Subject, Thumbprint, NotAfter
```

## 2. 在 Mac 上打包、签名和公证

安装 Xcode、uv 和 NSIS。按 [README 维护者发布](../README.md#维护者发布)完成测试、版本检查和扩展 CRX 签名，确认 `dist` 内的扩展 ZIP、CRX 和版本信息来自同一次构建。

本地验证使用 `python3 tools/build_installers.py --unsigned-test`。输出仅放在 `dist/unsigned-test/`。其中的应用使用本机临时签名，安装包没有发行签名。请勿分发该目录。

正式构建时，先归档上次的 `dist/for-signing/`。将下方的 Team ID 替换为获批团队的十位标识。

```sh
python3 tools/build_installers.py --mac-team YOURTEAMID --notary-profile AEOMS-notary
```

脚本先签两套 Python 运行环境中的动态库、解释器和通用版 `AEOMS.app`，启用强化运行时和安全时间戳，再用 Installer 身份分别签 `AEOMS-Migrate.pkg` 和 `AEOMS-Setup.pkg`。Apple 公证返回 `Accepted` 后，脚本附加并验证公证票据，调用 Gatekeeper 检查安装包。任一步失败都不会生成本次待签目录。可查阅 [Apple 公证说明](https://developer.apple.com/documentation/security/notarizing-macos-software-before-distribution)。

若 Apple 退回安装包，用提交 ID 在签名机查看原因。先修正报错，再重新构建。

```sh
xcrun notarytool log SUBMISSION_ID --keychain-profile AEOMS-notary
```

成功后，把终端中 Windows 待签文件的 SHA-256、源代码提交号和测试结果记入审批单。通过公司批准的渠道将项目工具和整个 `dist/for-signing/` 传至 Windows 签名机，保留目录结构。

## 3. 在 Windows 上签名并生成最终校验清单

从审批记录取待签 EXE 的 SHA-256，核对 IT 提供的证书指纹与 RFC 3161 服务地址。脚本会在签名前对照审批记录校验文件。`/sha1` 只用于选择证书，文件摘要和时间戳摘要均用 SHA-256。详见 [Microsoft SignTool 参数](https://learn.microsoft.com/en-us/windows/win32/seccrypto/signtool)。

```powershell
$thumb = Read-Host '证书指纹（40 位，不含空格）'
$hash = Read-Host '审批记录中的待签 EXE SHA-256'
$tsa = Read-Host 'IT 提供的时间戳服务地址'
py -3 tools/sign_installers.py --thumbprint $thumb --sha256 $hash --timestamp $tsa
if ($LASTEXITCODE -ne 0) { throw '签名或验签失败，请停止发布' }
Get-AuthenticodeSignature .\dist\for-signing\AEOMS-Setup.exe |
    Format-List Status, SignerCertificate, TimeStamperCertificate
```

确认状态为 `Valid`，发布者与审批主体一致，且时间戳证书存在。脚本在临时副本上签名，验证通过后才替换 EXE 并写入 `SHA256SUMS.txt`。签名可识别发布者，新包仍可能触发 [Microsoft SmartScreen 信誉提示](https://learn.microsoft.com/en-us/windows/apps/package-and-deploy/smartscreen-reputation)。

## 4. 发布前验收

- [ ] 将签名后的目录取回 Mac。核对 PKG、更新助手 ZIP、扩展 ZIP 和 CRX 与先前的构建文件逐字节一致。在最终目录执行下列检查。
- [ ] 在员工同策略的 Windows 电脑、Apple 芯片 Mac 和 Intel Mac 上测试首次安装和覆盖安装。核对发布者、安装路径和升级后的用户设置。
- [ ] 分别在 Edge、Chrome 加载同一扩展目录并启用一键更新。检查 Windows 桌面入口、Mac 个人「应用程序」下的实体启动器和扩展目录、工作台登录、助手连接和版本更新。不得为通过测试而关闭系统防护。
- [ ] 仅使用验收通过的最终文件发布。上传后重新下载并对照审批单中的最终哈希，最后更新扩展版本清单。保留公证提交 ID 和签名验证记录。

```sh
shasum -a 256 -c SHA256SUMS.txt
pkgutil --check-signature AEOMS-Migrate.pkg
xcrun stapler validate AEOMS-Migrate.pkg
spctl --assess --type install --verbose=2 AEOMS-Migrate.pkg
pkgutil --check-signature AEOMS-Setup.pkg
xcrun stapler validate AEOMS-Setup.pkg
spctl --assess --type install --verbose=2 AEOMS-Setup.pkg
```
