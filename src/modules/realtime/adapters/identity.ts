import { Injectable } from '@nestjs/common';
import type { IdentityUserSession } from '@/modules/identity/identity.facade';
import { UserService } from '@/modules/identity/user/user.service';

@Injectable()
export class RealtimeIdentityLookup {
  constructor(private readonly userService: UserService) {}

  public async validateUser(
    userId: string,
  ): Promise<IdentityUserSession | null> {
    return this.userService.validateUser(userId);
  }
}
