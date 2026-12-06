# 《宿网通》系统 ER 图与五步闭环业务流程图说明

> 对应数据库：MySQL 8.4.7 Community Server（数据库名 `suwangtong`，InnoDB，`utf8mb4_unicode_ci`）  
> 建表脚本：`server/sql/schema.sql`  
> 可编辑源文件：
> - `宿网通-MySQL十表ER图.drawio`（可用浏览器打开 `https://app.diagrams.net` 直接打开、微调排版并导出高清 PNG/SVG）
> - `宿网通-五步闭环与RBAC流程图.drawio`（同上，支持自由拖拽导出）

---

## 一、MySQL 10 张表 E-R 关系图（Mermaid 版）

```mermaid
erDiagram
    STUDENTS ||--o{ TICKETS : "提交报修 (student_id)"
    BUILDINGS ||--o{ TICKETS : "故障所属楼栋 (building_id)"
    BUILDINGS ||--o{ STUDENTS : "学生所属楼栋 (building_id)"
    USERS ||--o{ TICKETS : "指派处理 (assignee)"
    USERS ||--o{ AUDIT_LOGS : "操作留痕 (user_name)"
    USERS ||--o{ ANNOUNCEMENTS : "发布维护公告 (publisher)"

    TICKETS {
        int id PK "主键"
        varchar no UK "唯一工单号 GX..."
        varchar title "故障标题"
        varchar building_id FK "楼栋ID (M1/F1)"
        varchar room "宿舍房号"
        varchar fault_type "故障类型"
        varchar priority "优先级 normal/urgent"
        varchar status "五步闭环状态"
        varchar student_id FK "实名学号"
        varchar assignee FK "指派网管/老师"
        text resolution "解决方案"
        longtext logs_json "流转时间线"
        longtext followups_json "回访评价"
    }

    STUDENTS {
        int id PK "主键"
        varchar student_id UK "学号"
        varchar name "姓名"
        varchar class_name "班级"
        varchar building_id FK "绑定楼栋"
        varchar phone_mask "脱敏手机号"
        varchar id_card_mask "脱敏身份证掩码"
        varchar id_card_hash "独立加盐SHA-256"
        varchar id_card_salt "身份证随机盐"
        varchar password_hash "加盐口令哈希"
        varchar password_salt "口令随机盐"
    }

    BUILDINGS {
        varchar id PK "楼栋编号 M1/F1"
        varchar name "楼栋名称"
        int floors "楼层数"
        int rooms "宿舍间数"
        int ap_count "面板AP数"
        int switch_count "交换机数"
        varchar status "网络状态"
        double online_rate "在线率(%)"
        double latency_ms "平均时延(ms)"
        double loss_rate "丢包率(%)"
    }

    USERS {
        int id PK "主键"
        varchar username UK "登录账号"
        varchar name "姓名"
        varchar role "角色 admin/teacher"
        varchar scope_building "负责楼栋范围"
        varchar salt "口令盐"
        varchar password_hash "加盐口令哈希"
    }

    ANNOUNCEMENTS {
        int id PK "主键"
        varchar title "公告标题"
        text body "公告正文"
        varchar level "important/normal"
        varchar publisher "发布部门"
        varchar ts "发布时间"
    }

    GUIDES {
        int id PK "主键"
        varchar tag "自助/技能"
        varchar title "排查指南标题"
        int minutes "预计耗时"
        int done_count "累计打卡人数"
        longtext content_json "正文与自测题"
    }

    PLEDGES {
        int id PK "主键"
        varchar name "签署人姓名"
        varchar grade "班级/年级"
        varchar ts "签署时间"
    }

    AUDIT_LOGS {
        int id PK "主键"
        varchar ts "操作时间"
        varchar user_name "脱敏操作人"
        varchar method "HTTP方法"
        varchar path "剔除凭据路径"
        int status_code "状态码"
        int ms "耗时(ms)"
        varchar ip "来源IP"
    }

    SECURITY_EVENTS {
        int id PK "主键"
        varchar ts "发生时间"
        varchar type "拦截类型"
        varchar rule_id "规则ID"
        varchar severity "风险等级"
        varchar source_ip "来源IP"
        varchar target "目标接口"
        varchar action "blocked"
    }

    KV_STORE {
        varchar k PK "配置集合键名"
        longtext v_json "JSON元数据"
        timestamp updated_at "更新时间"
    }
```

---

## 二、工单五步闭环与安全鉴权流程图（Mermaid 版）

```mermaid
flowchart LR
    A["① 学生端发现断网<br/>自助排查 / 诊断演示"] --> B["实名登录与人机校验<br/>（学号 + 加盐SHA-256核验）"]
    B --> C{"WAF 注入拦截<br/>& 频率限制"}
    C -- "异常请求" --> C1["阻断并写入<br/>security_events"]
    C -- "校验通过" --> D["② 在线提交报修工单<br/>生成 GX 编号 · pending"]
    D --> E["③ 后台 RBAC 审核派单<br/>分配值班老师 · assigned"]
    E --> F["④ 现场排查 AP/交换机/网口<br/>维修处理 · processing"]
    F --> G["填写解决方案与时间线<br/>待学生确认 · resolved"]
    G --> H["⑤ 学生确认修复并评价<br/>闭环归档 · closed"]
    D -. "InnoDB 事务落盘" .-> DB[("MySQL 8.4.7<br/>suwangtong 10张表")]
    H -. "写入 followups_json<br/>与 audit_logs" .-> DB
    DB --> NOC["NOC 运维大屏实时联动<br/>楼栋状态 / 解决率 / 告警拓扑"]
```

---

## 三、答辩口述要点（防追问速记）

1. **为什么分 10 张表而不是 1 张大表？**  
   按职责解耦为四类：**核心业务**（`tickets`、`students`、`buildings`、`users`）、**门户内容与互动**（`announcements`、`guides`、`pledges`）、**安全审计**（`audit_logs`、`security_events`）和**扩展元数据**（`kv_store`），既满足范式查询（如按 `building_id`、`status`、`student_id` 建索引），又方便答辩现场用 SQL 直接查验。
2. **学生隐私怎么保护？**  
   `students` 表中**绝不存明文密码和明文身份证号**，只存 `id_card_mask`（脱敏掩码）+ 独立随机盐 `id_card_salt` 算出的 `id_card_hash`（SHA-256），且 `audit_logs` 落库前会自动剔除路径中的敏感参数。
3. **五步闭环状态机怎么防止越权操作？**  
   后台接口按 `users.role`（`admin` / `teacher`）及 `scope_building` 做 RBAC 校验，学生只能查看/评价自己 `student_id` 下的工单，管理员/值班老师才能推进 `pending → assigned → processing → resolved` 状态。
