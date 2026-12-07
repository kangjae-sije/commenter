/** 별도 테스트 DB(이름이 _test로 끝나야 reset-db가 비운다). */
export const TEST_DATABASE_URL =
  process.env.TEST_DATABASE_URL ?? 'postgresql://commenter:commenter@localhost:54329/commenter_test'
