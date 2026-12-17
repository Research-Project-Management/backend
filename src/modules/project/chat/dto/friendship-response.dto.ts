import { ApiProperty } from '@nestjs/swagger';
import { FriendshipStatus } from '@prisma/client';

export class FriendUserDetailDto {
  @ApiProperty()
  id!: string;

  @ApiProperty()
  email!: string;

  @ApiProperty()
  name!: string;

  @ApiProperty({ type: String, nullable: true })
  avatar!: string | null;

  @ApiProperty({ type: String, nullable: true })
  institution!: string | null;
}

export class FriendEntryResponseDto {
  @ApiProperty()
  friendshipId!: string;

  @ApiProperty({ type: FriendUserDetailDto })
  friend!: FriendUserDetailDto;

  @ApiProperty({ type: Date })
  since!: Date;
}

export class FriendRequestUserDto {
  @ApiProperty()
  id!: string;

  @ApiProperty()
  email!: string;

  @ApiProperty()
  name!: string;

  @ApiProperty({ type: String, nullable: true })
  avatar!: string | null;
}

export class PendingFriendRequestItemDto {
  @ApiProperty()
  id!: string;

  @ApiProperty({ type: FriendRequestUserDto })
  user!: FriendRequestUserDto;

  @ApiProperty({ type: Date })
  createdAt!: Date;
}

export class PendingFriendRequestsResponseDto {
  @ApiProperty({ type: [PendingFriendRequestItemDto] })
  incoming!: PendingFriendRequestItemDto[];

  @ApiProperty({ type: [PendingFriendRequestItemDto] })
  outgoing!: PendingFriendRequestItemDto[];
}

export class UserFriendshipStatusDto {
  @ApiProperty()
  id!: string;

  @ApiProperty({ enum: FriendshipStatus })
  status!: FriendshipStatus;

  @ApiProperty()
  isRequester!: boolean;
}

export class UserConnectionContextDto {
  @ApiProperty({ type: [String] })
  sharedProjects!: string[];

  @ApiProperty()
  mutualFriendsCount!: number;
}

export class ChatSearchUserResponseDto {
  @ApiProperty()
  id!: string;

  @ApiProperty()
  email!: string;

  @ApiProperty()
  name!: string;

  @ApiProperty({ type: String, nullable: true })
  avatar!: string | null;

  @ApiProperty({ type: String, nullable: true })
  institution!: string | null;

  @ApiProperty({ type: UserFriendshipStatusDto, nullable: true })
  friendship!: UserFriendshipStatusDto | null;

  @ApiProperty({ type: UserConnectionContextDto })
  connectionContext!: UserConnectionContextDto;
}

export class FriendshipRecordResponseDto {
  @ApiProperty()
  id!: string;

  @ApiProperty()
  requesterId!: string;

  @ApiProperty()
  addresseeId!: string;

  @ApiProperty({ enum: FriendshipStatus })
  status!: FriendshipStatus;

  @ApiProperty({ type: Date })
  createdAt!: Date;

  @ApiProperty({ type: Date })
  updatedAt!: Date;
}
