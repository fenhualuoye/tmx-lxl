use super::*;
use std::fs;
#[test]
fn masks_both_directions_and_protects_business_context(){
    let p=Policy::new(&std::env::temp_dir().join("qy-no-policy")).unwrap();
    let check=|q:&str,a:&str|{
        let mut rows=[json!({"text":q,"role":"user"}),json!({"text":a,"role":"assistant"})];
        content::sanitize(&mut rows,&p);
        rows
    };
    let public=check("分析2025年的公开财报","好");
    assert_eq!(public[0]["hits"],json!([]));
    let split=check("核对合同，发给外包公司","合计350万元");
    assert!(split.iter().all(|v|v["text"].is_null()));
    assert!(split[0]["hits"].to_string().contains("疑似对外"));
    let words=check("这份名单只在我们两个人之间流转","明白");
    assert!(words[1]["hits"].to_string().contains("相似样本"));
    let contact=check("请联系张小明，手机号为１３８００００００００，明天开会","小明已确认，发到abc@example.org");
    let safe=json!(contact).to_string();
    for bad in ["小明","138000","１３８","abc@"]{assert!(!safe.contains(bad),"{bad}");}
    assert!(safe.contains("明天开会")&&safe.contains("已确认"));
    let table=check("核对 Rowan Trent","Full Name|Team\nRowan Trent|QA");
    assert!(!json!(table).to_string().contains("Rowan"));
    assert!(table[1]["text"].as_str().unwrap().contains("QA"));
    let neg=check("不要发给外部，手机13800000000","收到");
    assert!(!neg[0]["hits"].to_string().contains("疑似对外"));
}

#[test]
fn unanswered_prompt_alerts_immediately_and_replay_cannot_reveal_text(){
    let db=Store::demo().unwrap();
    let mut p=Policy::empty();
    let prompt=json!({"source":"codex","session":"s","role":"user","turn":"t","time":11,"id":"u",
        "text":"请联系张小明，核对合同","hits":[]});
    let answer=json!({"source":"codex","session":"s","role":"assistant","turn":"t","time":12,"id":"a",
        "text":"小明确认金额350万元","hits":[]});
    pair::receive(&db.conn,&mut p,prompt.clone()).unwrap();
    let first=risks::list(&db).unwrap();
    assert_eq!(first[0]["rules"],json!(["姓名"]));
    assert!(db.rows("messages").unwrap()[0]["text"].is_null());
    pair::receive(&db.conn,&mut p,answer.clone()).unwrap();
    let closed=risks::list(&db).unwrap();
    assert_eq!(closed.len(),1);
    assert_ne!(closed[0]["id"],first[0]["id"]);
    assert_eq!(closed[0]["level"],"中");
    for row in [prompt,answer]{pair::receive(&db.conn,&mut p,row).unwrap();}
    assert_eq!(risks::list(&db).unwrap(),closed);
    assert!(db.rows("messages").unwrap().iter().all(|r|r["text"].is_null()));
}

#[test]
fn staggered_pairs_rollback_and_review_history(){
    let root=std::env::temp_dir().join(format!("qy-review-{}-{}",std::process::id(),otel::now()));
    let mut db=Store::open(&root,&root.join("audit.sqlite3")).unwrap();
    let mut p=Policy::new(&root).unwrap();
    let row=|id:&str,session:&str,role:&str,text:&str|json!({"id":id,"session":session,"source":"codex","time":12,"role":role,"turn":"t","text":text,"hits":[]});
    for v in [row("1","s","user","合同内容-ONLY-IN-MEMORY"),row("2","x","assistant","另一个会话")]{
        pair::receive(&db.conn,&mut p,v).unwrap();
    }
    assert!(db.rows("messages").unwrap().iter().all(|r|r["text"].is_null()));
    pair::receive(&db.conn,&mut p,row("3","s","assistant","三百万元")).unwrap();
    pair::receive(&db.conn,&mut p,row("4","x","user","普通提问")).unwrap();
    let all=db.rows("messages").unwrap();
    assert!(!json!(all).to_string().contains("ONLY-IN-MEMORY"));
    assert_eq!(all.iter().filter(|r|r["text"].is_string()).count(),2);
    let list=risks::list(&db).unwrap();
    assert_eq!(list.len(),1);
    let request=json!({"id":list[0]["id"],"state":"处理中","version":0});
    assert_eq!(risks::review(&mut db,&request).unwrap().status(),200);
    assert_eq!(risks::review(&mut db,&request).unwrap().status(),409);
    drop(db);
    let mut db=Store::open(&root,&root.join("audit.sqlite3")).unwrap();
    let current=risks::list(&db).unwrap().remove(0);
    assert_eq!(current["state"],"处理中");
    let done=json!({"id":current["id"],"version":current["version"],"state":"已解决"});
    assert_eq!(risks::review(&mut db,&done).unwrap().status(),200);
    assert_eq!(risks::list(&db).unwrap()[0]["history"].as_array().unwrap().len(),2);
    drop(db);
    for f in fs::read_dir(&root).unwrap(){fs::remove_file(f.unwrap().path()).unwrap();}
    fs::remove_dir(root).unwrap();
}
