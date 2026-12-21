import uuid
from fastapi import APIRouter,Depends,Query
from fastapi.responses import Response
from sqlalchemy.orm import Session
from app.db import get_db
from app.deps import get_current_user
from app.models import User
from app import accounts_workspace as service
from app.download_headers import attachment_content_disposition_headers
from app.audit import log_event

router=APIRouter(prefix='/accounts',tags=['accounts-workspace'])

@router.get('/setup')
def setup(user:User=Depends(get_current_user),db:Session=Depends(get_db)):
    return service.setup_status(db,user)

from app.opening_migration import OpeningMigrationCreate, post_opening_migration

@router.post('/setup/postings')
def opening_posting(payload:OpeningMigrationCreate,user:User=Depends(get_current_user),db:Session=Depends(get_db)):
    result=post_opening_migration(db,user,payload)
    db.commit()
    return result

@router.get('/documents')
def documents(bank_id:uuid.UUID|None=None,q:str='',kind:str='',group_versions:bool=False,date_from:str='',date_to:str='',offset:int=Query(0,ge=0),limit:int=Query(50,ge=1,le=100),user:User=Depends(get_current_user),db:Session=Depends(get_db)):
    rows=service.document_rows(db,user,bank_id)
    if group_versions:rows=[version for group in service.group_documents(rows) for version in group['versions']]
    rows=[r for r in rows if (not kind or r['kind']==kind) and (not date_from or r['date']>=date_from) and (not date_to or r['date']<=date_to) and q.lower() in (r['title']+' '+r['bank_name']+' '+r['status']+' '+r.get('case_number','')).lower()]
    if group_versions:rows=service.group_documents(rows)
    page=rows[offset:offset+limit]
    # Fail closed on metadata as well as downloads, including historical case scopes.
    for r in page:
        if r['download']:
            for version in r.get('versions',[r]):service.document_content(db,user,version['id'])
        elif r['bank_id']:service.authorise_bank(db,user,uuid.UUID(r['bank_id']))
    return dict(items=page,total=len(rows))

@router.get('/documents/{identity}/download')
def download(identity:str,user:User=Depends(get_current_user),db:Session=Depends(get_db)):
    content,content_type,name=service.document_content(db,user,identity)
    log_event(db,actor_user_id=user.id,action='accounts.document.download',entity_type='account_document',entity_id=identity,meta={'filename':name})
    db.commit()
    return Response(content,media_type=content_type,headers={**attachment_content_disposition_headers(name),'X-Content-Type-Options':'nosniff','Cache-Control':'no-store'})


@router.get('/documents/{identity}/preview')
def preview(identity:str,user:User=Depends(get_current_user),db:Session=Depends(get_db)):
    result=service.document_preview(db,user,identity)
    log_event(db,actor_user_id=user.id,action='accounts.document.preview',entity_type='account_document',entity_id=identity)
    db.commit()
    from fastapi.responses import JSONResponse
    return JSONResponse(result,headers={'Cache-Control':'no-store','X-Content-Type-Options':'nosniff'})
