-- =====================================================================
-- 宿网通 · 校园宿舍网络故障报修工单系统 MySQL 8.4 数据库建表脚本
-- 字符集：utf8mb4 / 存储引擎：InnoDB / 隐私合规：零明文口令与身份证
-- =====================================================================

CREATE DATABASE IF NOT EXISTS `suwangtong`
  DEFAULT CHARACTER SET utf8mb4
  DEFAULT COLLATE utf8mb4_unicode_ci;

USE `suwangtong`;

-- 1. 报修工单表（五步闭环核心业务表）
CREATE TABLE IF NOT EXISTS `tickets` (
  `id`            INT UNSIGNED NOT NULL COMMENT '主键ID',
  `no`            VARCHAR(32)  NOT NULL COMMENT '工单编号（如 GX20261117001）',
  `title`         VARCHAR(120) NOT NULL DEFAULT '' COMMENT '故障标题',
  `building_id`   VARCHAR(16)  NOT NULL DEFAULT '' COMMENT '楼栋ID（M1/F1）',
  `building`      VARCHAR(64)  NOT NULL DEFAULT '' COMMENT '楼栋名称',
  `room`          VARCHAR(32)  NOT NULL DEFAULT '' COMMENT '宿舍房间号',
  `fault_type`    VARCHAR(32)  NOT NULL DEFAULT 'other' COMMENT '故障类型',
  `description`   TEXT         COMMENT '故障详细描述',
  `priority`      VARCHAR(16)  NOT NULL DEFAULT 'normal' COMMENT '优先级（normal/urgent）',
  `status`        VARCHAR(16)  NOT NULL DEFAULT 'pending' COMMENT '状态（pending/assigned/processing/resolved/closed）',
  `student_id`    VARCHAR(32)  NOT NULL DEFAULT '' COMMENT '实名学号',
  `student_name`  VARCHAR(64)  NOT NULL DEFAULT '' COMMENT '报修学生姓名',
  `student_phone` VARCHAR(32)  NOT NULL DEFAULT '' COMMENT '联系手机号',
  `assignee`      VARCHAR(64)  NOT NULL DEFAULT '' COMMENT '指派网管/值班老师',
  `resolution`    TEXT         COMMENT '解决方案',
  `logs_json`     LONGTEXT     COMMENT '工单流转时间线（JSON）',
  `followups_json` LONGTEXT    COMMENT '学生回访评价记录（JSON）',
  `created_at`    VARCHAR(40)  NOT NULL DEFAULT '' COMMENT '创建时间（ISO）',
  `updated_at`    VARCHAR(40)  NOT NULL DEFAULT '' COMMENT '更新时间（ISO）',
  PRIMARY KEY (`id`),
  UNIQUE KEY `uk_ticket_no` (`no`),
  KEY `idx_ticket_status` (`status`),
  KEY `idx_ticket_student` (`student_id`),
  KEY `idx_ticket_building` (`building_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci COMMENT='宿舍网络故障报修工单表';

-- 2. 实名注册学生表（隐私合规：仅存独立加盐 SHA-256 哈希与掩码，绝不明文存身份证/口令）
CREATE TABLE IF NOT EXISTS `students` (
  `id`            INT UNSIGNED NOT NULL COMMENT '主键ID',
  `student_id`    VARCHAR(32)  NOT NULL COMMENT '学号（唯一）',
  `name`          VARCHAR(64)  NOT NULL DEFAULT '' COMMENT '姓名',
  `class_name`    VARCHAR(64)  NOT NULL DEFAULT '' COMMENT '班级',
  `gender`        VARCHAR(8)   NOT NULL DEFAULT '' COMMENT '性别（男/女）',
  `building_id`   VARCHAR(16)  NOT NULL DEFAULT '' COMMENT '绑定宿舍楼栋（M1/F1）',
  `phone`         VARCHAR(32)  NOT NULL DEFAULT '' COMMENT '绑定手机号',
  `phone_mask`    VARCHAR(32)  NOT NULL DEFAULT '' COMMENT '脱敏手机号',
  `id_card_mask`  VARCHAR(32)  NOT NULL DEFAULT '' COMMENT '脱敏身份证号',
  `id_card_hash`  VARCHAR(128) NOT NULL DEFAULT '' COMMENT '独立加盐身份证不可逆哈希',
  `id_card_salt`  VARCHAR(64)  NOT NULL DEFAULT '' COMMENT '身份证专用随机盐',
  `password_hash` VARCHAR(128) NOT NULL DEFAULT '' COMMENT '加盐口令哈希',
  `password_salt` VARCHAR(64)  NOT NULL DEFAULT '' COMMENT '口令随机盐',
  `created_at`    VARCHAR(40)  NOT NULL DEFAULT '' COMMENT '注册时间',
  `extra_json`    LONGTEXT     COMMENT '扩展字段（JSON）',
  PRIMARY KEY (`id`),
  UNIQUE KEY `uk_student_id` (`student_id`),
  KEY `idx_student_phone` (`phone`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci COMMENT='实名注册学生表（脱敏合规）';

-- 3. 运维后台账号表（管理员 + 值班老师 RBAC）
CREATE TABLE IF NOT EXISTS `users` (
  `id`             INT UNSIGNED NOT NULL COMMENT '主键ID',
  `username`       VARCHAR(64)  NOT NULL COMMENT '登录账号',
  `name`           VARCHAR(64)  NOT NULL DEFAULT '' COMMENT '姓名',
  `role`           VARCHAR(32)  NOT NULL DEFAULT 'teacher' COMMENT '角色（admin/teacher）',
  `scope_building` VARCHAR(32)  NOT NULL DEFAULT '' COMMENT '负责楼栋范围',
  `salt`           VARCHAR(64)  NOT NULL DEFAULT '' COMMENT '口令盐',
  `password_hash`  VARCHAR(128) NOT NULL DEFAULT '' COMMENT '加盐口令哈希',
  `extra_json`     LONGTEXT     COMMENT '扩展字段（JSON）',
  PRIMARY KEY (`id`),
  UNIQUE KEY `uk_username` (`username`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci COMMENT='管理员与值班老师账号表';

-- 4. 校园网络公告表
CREATE TABLE IF NOT EXISTS `announcements` (
  `id`        INT UNSIGNED NOT NULL COMMENT '主键ID',
  `title`     VARCHAR(160) NOT NULL DEFAULT '' COMMENT '公告标题',
  `body`      TEXT         COMMENT '公告正文',
  `level`     VARCHAR(16)  NOT NULL DEFAULT 'normal' COMMENT '级别（important/normal）',
  `publisher` VARCHAR(64)  NOT NULL DEFAULT '' COMMENT '发布部门',
  `ts`        VARCHAR(40)  NOT NULL DEFAULT '' COMMENT '发布时间',
  PRIMARY KEY (`id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci COMMENT='校园网络公告表';

-- 5. 校园文明上网倡议签署表
CREATE TABLE IF NOT EXISTS `pledges` (
  `id`    INT UNSIGNED NOT NULL COMMENT '主键ID',
  `name`  VARCHAR(64)  NOT NULL DEFAULT '' COMMENT '签署人姓名',
  `grade` VARCHAR(64)  NOT NULL DEFAULT '' COMMENT '班级/年级',
  `ts`    VARCHAR(40)  NOT NULL DEFAULT '' COMMENT '签署时间',
  PRIMARY KEY (`id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci COMMENT='文明上网倡议签署记录表';

-- 6. 脱敏审计日志表
CREATE TABLE IF NOT EXISTS `audit_logs` (
  `id`          INT UNSIGNED NOT NULL COMMENT '主键ID',
  `ts`          VARCHAR(40)  NOT NULL DEFAULT '' COMMENT '操作时间',
  `user_name`   VARCHAR(64)  NOT NULL DEFAULT '' COMMENT '操作人（脱敏）',
  `method`      VARCHAR(12)  NOT NULL DEFAULT '' COMMENT 'HTTP方法',
  `path`        VARCHAR(255) NOT NULL DEFAULT '' COMMENT '请求路径（已剔除凭据）',
  `status_code` INT          NOT NULL DEFAULT 200 COMMENT 'HTTP状态码',
  `ms`          INT          NOT NULL DEFAULT 0 COMMENT '耗时(ms)',
  `ip`          VARCHAR(64)  NOT NULL DEFAULT '' COMMENT '来源IP',
  PRIMARY KEY (`id`),
  KEY `idx_audit_user` (`user_name`),
  KEY `idx_audit_ts` (`ts`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci COMMENT='系统操作审计日志表';

-- 7. 安全拦截事件表（WAF / 爆破锁定 / 人机校验）
CREATE TABLE IF NOT EXISTS `security_events` (
  `id`              INT UNSIGNED NOT NULL COMMENT '主键ID',
  `ts`              VARCHAR(40)  NOT NULL DEFAULT '' COMMENT '发生时间',
  `type`            VARCHAR(32)  NOT NULL DEFAULT '' COMMENT '事件类型',
  `rule_id`         VARCHAR(32)  NOT NULL DEFAULT '' COMMENT '命中规则ID',
  `rule_name`       VARCHAR(120) NOT NULL DEFAULT '' COMMENT '规则名称',
  `severity`        VARCHAR(16)  NOT NULL DEFAULT '中危' COMMENT '风险等级',
  `source_ip`       VARCHAR(64)  NOT NULL DEFAULT '' COMMENT '来源IP',
  `target`          VARCHAR(255) NOT NULL DEFAULT '' COMMENT '目标接口',
  `action`          VARCHAR(32)  NOT NULL DEFAULT 'blocked' COMMENT '处置动作',
  `payload_preview` VARCHAR(512) NOT NULL DEFAULT '' COMMENT '脱敏载荷摘要',
  PRIMARY KEY (`id`),
  KEY `idx_sec_ts` (`ts`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci COMMENT='平台安全拦截事件表';

-- 8. 宿舍楼栋拓扑状态表
CREATE TABLE IF NOT EXISTS `buildings` (
  `id`           VARCHAR(16)  NOT NULL COMMENT '楼栋编号（M1/F1）',
  `name`         VARCHAR(64)  NOT NULL DEFAULT '' COMMENT '楼栋名称',
  `gender`       VARCHAR(8)   NOT NULL DEFAULT '' COMMENT '楼栋性别属性',
  `floors`       INT          NOT NULL DEFAULT 6 COMMENT '楼层数',
  `rooms`        INT          NOT NULL DEFAULT 120 COMMENT '宿舍间数',
  `ap_count`     INT          NOT NULL DEFAULT 24 COMMENT '面板AP数量',
  `switch_count` INT          NOT NULL DEFAULT 6 COMMENT '楼层交换机数量',
  `status`       VARCHAR(16)  NOT NULL DEFAULT 'normal' COMMENT '当前状态',
  `online_rate`  DOUBLE       NOT NULL DEFAULT 99.0 COMMENT '在线率(%)',
  `latency_ms`   DOUBLE       NOT NULL DEFAULT 12.0 COMMENT '平均时延(ms)',
  `loss_rate`    DOUBLE       NOT NULL DEFAULT 0.2 COMMENT '丢包率(%)',
  `note`         VARCHAR(255) NOT NULL DEFAULT '' COMMENT '状态说明',
  `extra_json`   LONGTEXT     COMMENT '扩展拓扑属性（JSON）',
  PRIMARY KEY (`id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci COMMENT='宿舍楼栋网络状态表';

-- 9. 自助排查指南与打卡统计表
CREATE TABLE IF NOT EXISTS `guides` (
  `id`           INT UNSIGNED NOT NULL COMMENT '指南ID',
  `tag`          VARCHAR(32)  NOT NULL DEFAULT '' COMMENT '分类标签',
  `title`        VARCHAR(120) NOT NULL DEFAULT '' COMMENT '指南标题',
  `minutes`      INT          NOT NULL DEFAULT 3 COMMENT '预计学习分钟数',
  `summary`      VARCHAR(255) NOT NULL DEFAULT '' COMMENT '摘要',
  `done_count`   INT          NOT NULL DEFAULT 0 COMMENT '累计打卡人数',
  `content_json` LONGTEXT     COMMENT '正文与自测题（JSON）',
  PRIMARY KEY (`id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci COMMENT='自助排查指南表';

-- 10. 系统配置与参考集合表（stats / knowledge / netNodes / studentRegistry / meta 等）
CREATE TABLE IF NOT EXISTS `kv_store` (
  `k`          VARCHAR(64) NOT NULL COMMENT '集合键名',
  `v_json`     LONGTEXT    COMMENT 'JSON内容',
  `updated_at` TIMESTAMP   NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`k`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci COMMENT='系统元数据与配置集合表';
