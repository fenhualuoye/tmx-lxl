-- Existing local demo department only. Preserve ownership and identity.
UPDATE sys_dept SET dept_name='乾元数创'
 WHERE dept_id=100 AND parent_id=0 AND dept_name='若依科技' AND del_flag='0';
