-- Fresh RuoYi schema only. Reserved IDs 7200 to 7207. No role receives automatic grants.
INSERT INTO sys_menu (menu_id,menu_name,parent_id,order_num,path,component,query,route_name,is_frame,is_cache,menu_type,visible,status,perms,icon,create_by,create_time,remark) VALUES
(7200,'工作会话审计',0,0,'work-audit','audit/work/index','','',1,1,'C','0','0','audit:work:list','monitor','admin',CURRENT_TIMESTAMP,'乾元工作会话'),
(7201,'设备管理',7200,1,'#',NULL,'','',1,1,'F','0','0','audit:work:device','#','admin',CURRENT_TIMESTAMP,'乾元工作会话'),
(7202,'查阅审批',7200,2,'#',NULL,'','',1,1,'F','0','0','audit:work:approve','#','admin',CURRENT_TIMESTAMP,'乾元工作会话'),
(7203,'授权查阅',7200,3,'#',NULL,'','',1,1,'F','0','0','audit:work:read','#','admin',CURRENT_TIMESTAMP,'乾元工作会话'),
(7204,'风险处置',7200,4,'#',NULL,'','',1,1,'F','0','0','audit:work:review','#','admin',CURRENT_TIMESTAMP,'乾元工作会话'),
(7205,'查阅日志',7200,5,'#',NULL,'','',1,1,'F','0','0','audit:work:log','#','admin',CURRENT_TIMESTAMP,'乾元工作会话'),
(7206,'查看风险片段',7200,6,'#',NULL,'','',1,1,'F','0','0','audit:work:reveal','#','admin',CURRENT_TIMESTAMP,'乾元工作会话'),
(7207,'企业策略管理',7200,7,'#',NULL,'','',1,1,'F','0','0','audit:work:policy','#','admin',CURRENT_TIMESTAMP,'维护及发布企业规则');
