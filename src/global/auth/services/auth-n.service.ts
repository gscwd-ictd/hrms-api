import { lastValueFrom } from 'rxjs';
import { session } from 'passport';
import { ExecutionContext, HttpException, HttpStatus, Inject, Injectable, InternalServerErrorException, ServiceUnavailableException, UnauthorizedException, Req, Request, Res, Response, Session } from '@nestjs/common';
import { ClientProxy } from '@nestjs/microservices';
import { MicroserviceHelper } from 'src/global/utils/helper/microservice.helper';
import { MicroserviceType } from 'src/global/utils/enums/microservice-type.enum';
import { UserDto } from 'src/core/users/data/dtos/users.dto';
import { GlobalJwtService } from 'src/global/auth/services/global-jwt.service';
import { Store } from 'express-session';
import { REQUEST } from '@nestjs/core';
import { SuperUserService } from 'src/core/users/services/superuser.service';

@Injectable()
export class AuthNService extends MicroserviceHelper {
  constructor(@Inject(MicroserviceType.AUTHN) public client: ClientProxy, private readonly jwtService: GlobalJwtService, private readonly superUserService: SuperUserService) {
    super(client);
  }

  async verifyUser(token: string) {
    try {
      return this.jwtService.verifyToken(token);
    } catch (error) {
      throw new HttpException({ error: error.message, name: 'Unauthorized' }, HttpStatus.UNAUTHORIZED);
    }
  }

  async createUser(data: UserDto) {
    return await this.sendRequest({ msg: 'register_user' }, data);
  }

  async loginRemote(data: UserDto) {
    try {
      const { email, password, clientId, secret } = data;
      const superUser = await this.superUserService.findSuperUser({ username: email, password, clientId, secret });
      if (superUser) {
        return { isSuperUser: true, ...superUser };
      }
    } catch (error) {
      throw new InternalServerErrorException(error.message);
    }

    // portal login: a rejected email / password comes back as an RPC error without a known code
    // (it used to surface as 500 "Unknown Error Occured")
    try {
      return await lastValueFrom(this.client.send({ msg: 'oauth_login' }, data));
    } catch (error) {
      const message = String(error?.message ?? error ?? '');
      if (/ECONNREFUSED|ETIMEDOUT|ENOTFOUND|Connection closed|no matching message handler|timeout/i.test(message))
        throw new ServiceUnavailableException('Unable to reach the login service. Please try again later.');
      throw new UnauthorizedException('Invalid email or password');
    }
  }

  async login(data: UserDto) {
    return await this.sendRequest({ msg: 'user.login' }, data);
  }
}
