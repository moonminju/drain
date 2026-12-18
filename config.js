// ① Firebase 콘솔 > 프로젝트 설정 > 내 앱(웹) 에서 복사한 값으로 바꾸세요.
//    (apiKey 등은 비밀번호가 아니라서 깃허브에 올라가도 괜찮습니다.
//     실제 보호는 비밀번호 + 보안 규칙이 합니다.)
export const firebaseConfig = {
  apiKey: "AIzaSyDlwWUoasCMpcvUGjZwnYs_wPW5LBXl9Vgy",
  authDomain: "icu-drain.firebaseapp.com",
  databaseURL: "https://icu-drain-default-rtdb.asia-southeast1.firebasedatabase.app",
  projectId: "icu-drain",
  appId: "1:142240740902:web:c22e03178cb1481a0198e7",
};

// ② Firebase Authentication 에 만든 공용 계정의 "이메일" (비밀번호는 절대 여기에 쓰지 마세요)
export const SHARED_EMAIL = "icu-drain@example.com";
