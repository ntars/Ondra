import 'package:material_ui/material_ui.dart';

import 'ambient_rail.dart';

/// 中栏的聊天面板。
///
/// 就是 [OndraAmbientRail] 本身，只是用「整页」的形态喂给中栏：
/// `focusAmount: 1` 让它不画左分界线、不铺神经元底纹，并把正文与输入盒收在
/// 720 的阅读宽度里居中——这一套整页形态手机上已经用了很久（[_MobileBody]
/// 的底层就是它），所以中栏没有另写一份对话。
///
/// 为什么聊天要住中栏：右栏已经锁死成状态面板。反过来让聊天留在右栏、
/// 状态面板挤在中栏，等于把「每天都用」的东西放在最窄的一格。
class OndraChatPage extends StatelessWidget {
  const OndraChatPage({super.key});

  @override
  Widget build(BuildContext context) =>
      const OndraAmbientRail(focusAmount: 1);
}
