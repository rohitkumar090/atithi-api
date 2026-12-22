import { Test, TestingModule } from '@nestjs/testing'
import { INestApplication } from '@nestjs/common'
import request from 'supertest'
import { App } from 'supertest/types.js'
import { AppModule } from './../src/app.module.js'

describe('Health (e2e)', () => {
  let app: INestApplication<App>

  beforeAll(async () => {
    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports: [AppModule],
    }).compile()

    app = moduleFixture.createNestApplication()
    await app.init()
  })

  it('/health (GET) reports liveness', async () => {
    const response = await request(app.getHttpServer()).get('/health').expect(200)

    expect(response.body).toMatchObject({ status: 'ok' })
    expect(typeof response.body.timestamp).toBe('string')
  })

  afterAll(async () => {
    await app.close()
  })
})
