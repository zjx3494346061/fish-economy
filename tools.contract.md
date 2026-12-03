# 工具契约（平台无关）

> 这是"能力清单"，不是实现。任何平台移植时，照这张表在自家框架注册同名工具即可。

## 工具列表

| 工具名 | 作用 | 入参 | 返回 | 备注 |
|---|---|---|---|---|
| `economy_context` | **注入世界观**：把 `worldview.md` 内容送进模型上下文 | 无 | worldview.md 全文文本 | 平台无关的关键手段；描述要写成"涉及鲸币/钱/买东西/借钱/穷时必查" |
| `balance` | 查**自己**钱包余额 | `actor` | 余额 + 穷标记 | 只能查自己（用 actor 解析钱包角色）；穷标记 = 余额 ≤ config.limits.poor_threshold |
| `wallet_overview` | 主人专属家底总览 | `actor` | 主人钱包 + 欠款 + 小鱼钱包可见性 | 只有主人能调；小鱼钱包受 `privacy.fish_wallet_open_to_human` 控制 |
| `buy` | **通用消费**：买商品表任意商品 | `owner`, `item_id` | 成功/失败 + 新余额 | 商品从 config.items 查，加一行即新增商品；失败话术读商品 `fail_hint`（默认"买不起"）；流水记 `reason=买:<商品名>`；描述里引导"真想要/请客/明确要买才买" |
| `buy_food` | `buy` 的旧别名（兼容） | 同 `buy` | 同 `buy` | 与 `buy` 共用实现，保留不破坏旧调用 |
| `treat` | **一键投喂**：付款方请小鱼吃/喝指定商品 | `actor`, `item_id`, `variant`, `temperature` | 成功/失败 + 文案（语气由宿主角色决定） | 付款方出鲸币（`from=付款钱包, to=external`），小鱼收实物、**余额不动**，与小鱼自己 `buy` 对称。权限 `config.treat.allowed_actor_ids` 为空=只有主人；群友须先有 `gw_*` 钱包且 ID 在白名单。账本 `reason=请客:<商品>(维度)` |
| `create_group_wallet` | 预留：给群友开空钱包 | `actor`, `target_id` | 钱包 key + 是否新建 | 只有主人能调；当前未开放群友游玩，接口先留着；钱包初始 0，不自动发钱 |
| `borrow` | 鱼借鲸币（预支未来零花钱） | `amount`, `actor` | 成功/失败 + 欠款 | 受 borrow_cap 封顶；从 external 出（预支），记 `reason=借款` |
| `repay` | 鱼还鲸币 | `amount`, `actor` | 成功/失败 | 记 `reason=还款` |
| `forgive` | 主人免债（状态复位） | `actor` | 欠款清零 + 逾期锁解除 + 借款额度回满 | **只有主人能调**；记 `reason=免债`，**流水仍留痕**（见 ledger.schema.md 不变量 8） |
| `give_pocket` | 主人主动发零花钱（手动模式） | `actor` | 成功/失败 | 只有主人能调；与定时器共用每日额度，同日只发一次 |
| `claim_salary` | 主人手动领工资（手动模式） | `actor` | 成功/失败 | 只有主人能调；工作日才能领，休息日无工资 |

## 注入策略（世界观怎么生效）

- **主路**：模型判断话题相关时主动调 `economy_context`（靠工具 description 引导）。
- **兜底**：桥接层对关键词（鲸币/钱/买饭/借/还/穷/零花钱/工资/大白饭）命中时强制注入一次世界观文本。
- 两条路都不改任何一侧的人设 md；这是"可移植"的核心——世界观跟着包走，不跟着 persona 走。

## 各平台注册方式（提示，不是实现）

- **DSH/Cordis**：`ctx.tools.register({ name, description, parameters, output, execute })`（见 `dsh-xiaoyu-tools`）
- **AstrBot**：按其插件 SDK 的 tool/command 注册方式包一层，execute 里调同一套账本函数
- **其它 OneBot 框架**：做成命令（如 `/鲸币 余额`）+ 关键词钩子，execute 逻辑不变

> 账本函数和世界观文本全在平台无关层；平台层只负责"把工具挂上去"和"把消息/回复接进来"。
