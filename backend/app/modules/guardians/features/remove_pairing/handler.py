from fastapi import HTTPException
from sqlalchemy.ext.asyncio import AsyncSession

import app.shared.contracts as shared_contracts
from app.modules.guardians import repo
from app.modules.guardians.dependencies import CurrentUser, lock_link


async def remove_pairing(skater_id: shared_contracts.DatabaseID, current_user: CurrentUser, session: AsyncSession):
    existing = await repo.get_link(session, skater_id)
    if not existing or current_user.id not in {skater_id, existing.guardian_id}:
        raise HTTPException(status_code=404, detail="Pairing not found")
    row = await lock_link(session, skater_id)
    if not row or current_user.id not in {skater_id, row.guardian_id}:
        raise HTTPException(status_code=404, detail="Pairing not found")
    await repo.delete_link(session, row)
    await session.commit()
