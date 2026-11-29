# Runtime bundle third-party notices

The APK builder packages a caller-supplied Linux ARM64 runtime archive; it does not download or copy runtime components itself. The party producing that archive must preserve the notices and corresponding source/license offers required by every included component and record exact versions and license texts alongside the archive.

| Component family | License handling required in the supplied bundle |
| --- | --- |
| Linux distribution and packages | Preserve each distribution/package's copyright notices, license texts, and source-offer obligations; there is no single license for a Linux root filesystem. |
| Node.js | Include the Node.js MIT license and all bundled dependency notices. |
| pi CLI | Include the exact pi release's license and bundled dependency notices. |
| PRoot | Include its GPL license text, source or source-offer materials, and notices for the exact build. |

No DSH code is copied or incorporated by this companion APK or its build script. A runtime archive cannot be considered release-ready until its producer supplies the applicable notices above.
