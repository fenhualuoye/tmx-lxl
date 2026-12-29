from pathlib import Path
import subprocess as sp,secrets,os,re
base=Path(__file__).resolve().parent
os.chdir(base)
os.umask(0o077)
state=base/'state'
def value(file):return (state/file).read_text().strip()
def query(statement):
    cmd=['docker','compose','exec','-T','db','sh','-ec','export MYSQL_PWD="$(cat /run/secrets/db_root)"; exec mysql --protocol=socket --default-character-set=utf8mb4 --batch --skip-column-names -uroot qy_offline']
    res=sp.run(cmd,input=statement.encode(),capture_output=True,timeout=90)
    if res.returncode:
        code=re.search(rb'ERROR \d+ \([^)]*\)(?: at line \d+)?',res.stderr)
        raise RuntimeError('数据库初始化失败 '+(code[0].decode() if code else '请检查容器状态'))
    return res.stdout.decode('utf8').strip()
if __name__=='__main__':
    count=int(query('SELECT COUNT(*) FROM information_schema.tables WHERE table_schema=DATABASE();'))
    if not count:
        assert not (state/'initialized').exists()
        java='/Library/Java/JavaVirtualMachines/temurin-17.jdk/Contents/Home/bin/java'
        cmd=[java,'-cp','tools:dist/app/spring-security-crypto.jar','HashAdmin']
        hashed=sp.run(cmd,input=value('admin')+'\n',text=True,capture_output=True,check=True).stdout.strip()
        assert re.fullmatch(r'\$2[aby]\$\d\d\$[a-zA-Z0-9./]{53}',hashed)
        pwd=value('app_db')
        assert re.fullmatch('[a-f0-9]{48}',pwd)
        schema='SET NAMES utf8mb4;\n'
        for filename in ['ry_20261117.sql','quartz.sql','qianyuan.sql','qianyuan-menu.sql','qianyuan-dept-brand.sql']:
            sql=(base/'dist/sql'/filename).read_text(encoding='utf-8-sig')
            assert not re.search(r'(?im)^\s*(?:use\s+|(?:drop|create)\s+database|source\s+\S+\.sql|grant\s+|load\s+data|system\s+)',sql)
            schema+=sql+'\n'
        schema+=f"""
UPDATE sys_user SET password='{hashed}',user_name='qyadmin',nick_name='乾元管理员',email='',phonenumber='',pwd_update_date=NOW() WHERE user_id=1;
UPDATE sys_user SET status='1',user_name='qy_sample',nick_name='停用示例',email='',phonenumber='' WHERE user_id=2;
UPDATE sys_dept SET leader='',phone='',email='';
DELETE FROM sys_notice;
UPDATE sys_config SET config_value='{secrets.token_hex(9)}' WHERE config_key='sys.user.initPassword';
CREATE USER 'qy_app'@'%' IDENTIFIED BY '{pwd}' REQUIRE SSL;
GRANT SELECT, INSERT, UPDATE, DELETE ON qy_offline.* TO 'qy_app'@'%';
"""
        query(schema)
        (state/'initialized').write_text('qy-mac-trial-18788\n')
    assert (state/'initialized').is_file()
    print('database',query('SELECT DATABASE();'))
    print('tables',query('SELECT COUNT(*) FROM information_schema.tables WHERE table_schema=DATABASE();'))
    print('admin',query("SELECT COUNT(*) FROM sys_user WHERE user_id=1 and user_name='qyadmin' and status='0';"))
    print('work turns',query('SELECT COUNT(*) FROM qy_turn;'))
    print('menu',query('SELECT COUNT(*) FROM sys_menu WHERE menu_id BETWEEN 7200 AND 7207;'))
