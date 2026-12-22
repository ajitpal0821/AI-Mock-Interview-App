import type { FieldValue, Timestamp } from "firebase/firestore";

export interface User{
    id:string;
    name:string;
    email:string;
    imageUrl:string;
    createdAt:Timestamp | FieldValue;
    updateAt:Timestamp | FieldValue;
}

export interface InterviewQuestion {
    question: string;
    answer: string;
    topic?: string;
}

export interface Interview {
    id: string;
    position: string;
    description: string;
    experience: number;
    userId: string;
    techStack: string;
    techStackNormalized?: string[];
    questions: InterviewQuestion[];
    createdAt: Timestamp;
    updatedAt?: Timestamp | FieldValue;
    updateAt?: Timestamp | FieldValue;
}

export interface UserAnswer {
    id: string;
    mockIdRef: string;
    question: string;
    correctanswer: string;
    useranswer: string;
    aiFeedback: string;
    aiRating: number;
    userId: string;
    topic?: string;
    techStackNormalized?: string[];
    attemptId?: string;
    attemptNumber?: number;
    isActive?: boolean;
    archivedAt?: Timestamp | FieldValue;
    createdAt?: Timestamp | FieldValue;
    createAt?: Timestamp | FieldValue;
    updatedAt?: Timestamp | FieldValue;
    updateAt?: Timestamp | FieldValue;
}

export interface AnswerAttempt {
    id?: string;
    attemptId: string;
    attemptNumber: number;
    userId: string;
    mockIdRef: string;
    answerDocId: string;
    question: string;
    correctanswer: string;
    useranswer: string;
    aiRating: number;
    aiFeedback: string;
    topic?: string;
    techStackNormalized?: string[];
    recordedAtIso: string;
    createdAt?: Timestamp | FieldValue;
}