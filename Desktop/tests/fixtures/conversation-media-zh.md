下面把草稿恢复和正常发送分开看。恢复只把未消费的输入交还给用户，不会自动重发。

### 中断后如何恢复草稿

```mermaid
flowchart TD
    %% receipt-recovery
    Draft["读取当前会话的草稿和版本"] --> Take["提交时记录原始输入与恢复回执"]
    Take --> Send["将用户消息交给会话运行时"]
    Send --> Consumed{"收到消息已消费的确认？"}
    Consumed -->|是| Settle["结算回执并保留已发送的历史记录"]
    Consumed -->|否| Interrupt["会话中断或工作进程退出"]
    Interrupt --> Queue{"上游队列仍可能发送这条消息？"}
    Queue -->|是| Cancel["先取消上游队列并确认结果"]
    Cancel --> Failed{"取消是否成功？"}
    Failed -->|否| Pause["保持待恢复状态，避免重复发送"]
    Failed -->|是| Restore["恢复为可编辑的会话草稿"]
    Queue -->|否| Restore
    Restore --> Merge["保留用户后来输入的文字、引用和附件"]
    Merge --> Done["等待用户检查并决定是否重新发送"]
```

### Mermaid 回复如何到达对话正文

```mermaid
sequenceDiagram
    participant User as 用户
    participant Composer as 会话输入框
    participant Draft as 草稿同步层
    participant Host as Electron 主进程
    participant Session as 会话运行时
    participant Runtime as Step Code
    participant Provider as 模型服务
    participant Transcript as 对话正文
    User->>Composer: 发送问题
    Composer->>Draft: 提交当前草稿版本
    Draft->>Host: 取出草稿并记录回执
    Host->>Session: 将输入交给对应会话
    Session->>Runtime: 写入 JSONL 请求
    Runtime->>Provider: 请求模型回复
    Provider-->>Runtime: 流式返回图表源码
    Runtime-->>Host: 发送消息增量
    Host-->>Transcript: 转发会话事件
    Transcript-->>User: 围栏闭合后显示 Mermaid 图表
```

### 对照截图

![工作区截图](<./桌面 样张.png>)
