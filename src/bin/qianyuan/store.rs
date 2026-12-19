use anyhow::{Context,Result,ensure};
use rusqlite::{params,Connection};
use serde_json::{Value as V,json};
use std::{path::{Path,PathBuf},fs,io::{BufReader,BufRead},time::SystemTime};

pub const TABLES:[&str;3]=["events","usage","messages"];
const FILES:[&str;3]=["native-events.jsonl","native-usage.jsonl","conversation-audit.jsonl"];
pub struct Store {
    pub conn:Connection, root:PathBuf,
    sync:Option<(SystemTime,u64)>,
}
pub fn save(db:&Connection,table:&str,v:&V)->Result<usize>{
    ensure!(TABLES.contains(&table),"unexpected record kind");
    let id=v["id"].as_str().context("id missing")?;
    let session=v["session"].as_str().context("session missing")?;
    let source=v["source"].as_str().unwrap_or("codex");
    ensure!(!id.is_empty()&&!session.is_empty(),"invalid key");
    let update=if table=="messages"&&source.starts_with("microsoft-copilot-"){
        " ON CONFLICT(source,id) DO UPDATE SET payload=excluded.payload,time=excluded.time WHERE payload<>excluded.payload"
    }else{" ON CONFLICT(source,id) DO NOTHING"};
    let sql=format!("INSERT INTO {table}(id,source,session,time,payload) VALUES(?,?,?,?,?){update}");
    let n=db.prepare_cached(&sql)?.execute(params![id,source,session,v["time"].as_i64(),serde_json::to_string(v)?])?;
    Ok(n)
}
impl Store{
    pub fn demo()->Result<Self>{
        Self::init(Path::new(""),Connection::open_in_memory()?)
    }
    pub fn open(root:&Path,db:&Path)->Result<Self>{
        fs::create_dir_all(db.parent().context("db directory")?)?;
        Self::init(root,Connection::open(db)?)
    }
    fn init(root:&Path,mut conn:Connection)->Result<Self>{
        conn.busy_timeout(std::time::Duration::from_secs(5))?;
        conn.execute_batch("PRAGMA journal_mode=WAL;PRAGMA synchronous=FULL;PRAGMA trusted_schema=OFF;")?;
        let tx=conn.transaction()?;
        tx.execute_batch("CREATE TABLE IF NOT EXISTS risk_reviews(
            id INTEGER PRIMARY KEY,risk_id TEXT NOT NULL,state TEXT NOT NULL,reviewed_at INTEGER NOT NULL);
            CREATE INDEX IF NOT EXISTS risk_reviews_by_risk ON risk_reviews(risk_id,id);")?;
        for (table,file) in TABLES.iter().zip(FILES){
            tx.execute_batch(&format!("CREATE TABLE IF NOT EXISTS {table}(
                id TEXT NOT NULL,source TEXT NOT NULL,session TEXT NOT NULL,time INTEGER,payload TEXT NOT NULL,
                PRIMARY KEY(source,id));
                CREATE INDEX IF NOT EXISTS {table}_session_time ON {table}(source,session,time);
                CREATE INDEX IF NOT EXISTS {table}_time ON {table}(time);"))?;
            let path=root.join(file);
            if !root.as_os_str().is_empty()&&path.try_exists()?{
                for (n,line) in BufReader::new(fs::File::open(path)?).lines().enumerate(){
                    let line=line?;
                    if line.trim().is_empty(){continue}
                    let v=serde_json::from_str(&line).with_context(||format!("{file} line {}",n+1))?;
                    save(&tx,table,&v)?;
                }
            }
        }
        tx.commit()?;
        let mut store=Self{conn,root:root.to_owned(),sync:None};
        store.sync_ms()?;
        ensure!(store.conn.query_row("PRAGMA quick_check",[],|r|r.get::<_,String>(0))?=="ok","SQLite integrity failure");
        Ok(store)
    }
    pub fn sync_ms(&mut self)->Result<()>{
        if self.root.as_os_str().is_empty(){return Ok(())}
        let file=self.root.join("microsoft-history/messages.json");
        if !file.try_exists()?{return Ok(())}
        let meta=fs::metadata(&file)?;
        let stamp=(meta.modified()?,meta.len());
        if self.sync==Some(stamp){return Ok(())}
        let rows:Vec<V>=serde_json::from_reader(BufReader::new(fs::File::open(file)?))?;
        let tx=self.conn.transaction()?;
        for row in rows{
            ensure!(matches!(row["source"].as_str(),Some("microsoft-copilot-csv"|"microsoft-copilot-uia")),"unknown import source");
            save(&tx,"messages",&row)?;
        }
        tx.commit()?;
        self.sync=Some(stamp);
        Ok(())
    }
    pub fn rows(&self,table:&str)->Result<Vec<V>>{
        ensure!(TABLES.contains(&table),"unexpected record kind");
        let order=if table=="usage"{"time DESC,rowid"}else{"rowid"};
        let mut stmt=self.conn.prepare_cached(&format!("SELECT payload FROM {table} ORDER BY {order}"))?;
        let values=stmt.query_map([],|row|row.get::<_,String>(0))?;
        values.map(|r|Ok(serde_json::from_str(&r?)?)).collect()
    }
    pub fn counts(&self)->Result<V>{
        let mut v=json!({});
        for t in TABLES{v[t]=json!(self.conn.query_row(&format!("SELECT count(*) FROM {t}"),[],|r|r.get::<_,i64>(0))?)}
        Ok(v)
    }
}
